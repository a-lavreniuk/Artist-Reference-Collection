import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AutoImportAssignment, AutoImportFolder } from '../shared/autoImport';

type JobState = 'pending' | 'queued' | 'failed' | 'blocked' | 'cancelled' | 'obsolete' | 'imported' | 'settled';
type SourceState = 'ask' | 'trash' | 'keep' | 'done' | 'error';

export type AutoImportJob = {
  id: string;
  folder_id: string;
  folder_path: string;
  path: string;
  signature: string;
  bytes: number;
  state: JobState;
  assignment: string | null;
  source_state: SourceState | null;
  error: string | null;
};

export type AutoImportFile = Pick<AutoImportJob, 'path' | 'signature' | 'bytes'>;

const initialized = new WeakSet<Database.Database>();

export function initAutoImportStore(
  db: Database.Database,
  legacy: { enabled: boolean; folderPath: string | null; sourceFilesAction: 'ask' | 'trash' }
): void {
  if (initialized.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS auto_import_settings (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      enabled INTEGER NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      active_batch TEXT
    );
    CREATE TABLE IF NOT EXISTS auto_import_folders (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      settings TEXT NOT NULL,
      legacy INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS auto_import_jobs (
      id TEXT PRIMARY KEY,
      folder_id TEXT NOT NULL,
      folder_path TEXT NOT NULL,
      path TEXT NOT NULL,
      signature TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      state TEXT NOT NULL,
      assignment TEXT,
      source_state TEXT,
      error TEXT,
      batch_id TEXT
    );
    CREATE INDEX IF NOT EXISTS auto_import_jobs_state ON auto_import_jobs(state, folder_id);
    CREATE INDEX IF NOT EXISTS auto_import_jobs_source ON auto_import_jobs(source_state, folder_id);
    CREATE TABLE IF NOT EXISTS auto_import_seen (
      folder_id TEXT NOT NULL,
      path TEXT NOT NULL,
      job_id TEXT NOT NULL REFERENCES auto_import_jobs(id),
      PRIMARY KEY (folder_id, path)
    );
  `);
  const settingsColumns = db.prepare('PRAGMA table_info(auto_import_settings)').all() as Array<{ name: string }>;
  if (!settingsColumns.some(({ name }) => name === 'active_batch')) {
    db.exec('ALTER TABLE auto_import_settings ADD COLUMN active_batch TEXT');
  }
  const jobColumns = db.prepare('PRAGMA table_info(auto_import_jobs)').all() as Array<{ name: string }>;
  if (!jobColumns.some(({ name }) => name === 'batch_id')) {
    db.exec('ALTER TABLE auto_import_jobs ADD COLUMN batch_id TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS auto_import_jobs_batch ON auto_import_jobs(batch_id)');
  db.transaction(() => {
    const added = db.prepare('INSERT OR IGNORE INTO auto_import_settings (singleton, enabled, paused) VALUES (1, ?, 0)')
      .run(Number(legacy.enabled));
    if (added.changes && legacy.folderPath) {
      saveAutoImportFolder(db, {
        id: randomUUID(),
        path: legacy.folderPath,
        enabled: true,
        tagIds: [],
        collectionIds: [],
        sourceAction: legacy.sourceFilesAction
      }, true);
    }
    if (db.prepare("SELECT 1 FROM auto_import_jobs WHERE state = 'queued' AND batch_id IS NULL LIMIT 1").get()) {
      const batch = beginAutoImportBatch(db);
      db.prepare("UPDATE auto_import_jobs SET batch_id = ? WHERE state = 'queued' AND batch_id IS NULL").run(batch);
    }
  })();
  initialized.add(db);
}

export function beginAutoImportBatch(db: Database.Database): string {
  const { active_batch: active } = db.prepare('SELECT active_batch FROM auto_import_settings WHERE singleton = 1')
    .get() as { active_batch: string | null };
  if (active && db.prepare("SELECT 1 FROM auto_import_jobs WHERE state = 'queued' AND batch_id = ? LIMIT 1").get(active)) {
    return active;
  }
  const batch = randomUUID();
  db.prepare('UPDATE auto_import_settings SET active_batch = ? WHERE singleton = 1').run(batch);
  return batch;
}

export function getAutoImportProgress(db: Database.Database): { current: number; total: number } | null {
  const progress = db.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN state = 'imported' THEN 1 ELSE 0 END) AS current,
    SUM(CASE WHEN state = 'queued' THEN 1 ELSE 0 END) AS remaining
    FROM auto_import_jobs WHERE batch_id = (SELECT active_batch FROM auto_import_settings WHERE singleton = 1)`)
    .get() as { total: number; current: number; remaining: number };
  return progress.remaining > 0 ? { current: progress.current, total: progress.total } : null;
}

export function autoImportSettings(db: Database.Database): { enabled: number; paused: number } {
  return db.prepare('SELECT enabled, paused FROM auto_import_settings WHERE singleton = 1').get() as {
    enabled: number; paused: number;
  };
}

export function listAutoImportFolders(db: Database.Database): Array<AutoImportFolder & { legacy: boolean }> {
  return (db.prepare('SELECT settings, legacy FROM auto_import_folders ORDER BY rowid').all() as
    Array<{ settings: string; legacy: number }>).map(({ settings, legacy }) => ({
    ...JSON.parse(settings) as AutoImportFolder,
    legacy: !!legacy
  }));
}

export function saveAutoImportFolder(db: Database.Database, folder: AutoImportFolder, legacy = false): void {
  db.prepare(`INSERT INTO auto_import_folders VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET path = excluded.path, settings = excluded.settings, legacy = excluded.legacy`)
    .run(folder.id, folder.path, JSON.stringify(folder), Number(legacy));
}

export function forgetAutoImportLocation(db: Database.Database, folderId: string): void {
  db.prepare('DELETE FROM auto_import_seen WHERE folder_id = ?').run(folderId);
  db.prepare("DELETE FROM auto_import_jobs WHERE folder_id = ? AND state != 'imported'").run(folderId);
}

export function observedAutoImportFiles(db: Database.Database, folderId: string): AutoImportJob[] {
  return db.prepare(`SELECT j.* FROM auto_import_seen s JOIN auto_import_jobs j ON j.id = s.job_id
    WHERE s.folder_id = ?`).all(folderId) as AutoImportJob[];
}

export function reconcileAutoImportFiles(
  db: Database.Database,
  folder: AutoImportFolder,
  present: ReadonlySet<string>,
  files: ReadonlyArray<AutoImportFile & { alreadyImported?: boolean }>
): void {
  const seen = new Map(observedAutoImportFiles(db, folder.id).map((job) => [job.path, job]));
  const forget = db.prepare('DELETE FROM auto_import_seen WHERE folder_id = ? AND path = ?');
  const obsolete = db.prepare(`UPDATE auto_import_jobs SET state = 'obsolete'
    WHERE id = ? AND state != 'imported'`);
  const insert = db.prepare(`INSERT INTO auto_import_jobs
    (id, folder_id, folder_path, path, signature, bytes, state) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const remember = db.prepare('INSERT INTO auto_import_seen VALUES (?, ?, ?)');
  db.transaction(() => {
    for (const [filePath, job] of seen) {
      if (present.has(filePath)) continue;
      forget.run(folder.id, filePath);
      obsolete.run(job.id);
    }
    for (const file of files) {
      const previous = seen.get(file.path);
      if (previous?.signature === file.signature && previous.state !== 'obsolete') continue;
      if (previous) {
        forget.run(folder.id, file.path);
        obsolete.run(previous.id);
      }
      const id = randomUUID();
      insert.run(id, folder.id, folder.path, file.path, file.signature, file.bytes,
        file.alreadyImported ? 'settled' : 'pending');
      remember.run(folder.id, file.path, id);
    }
    db.prepare(`DELETE FROM auto_import_jobs WHERE folder_id = ? AND state = 'obsolete'
      AND id NOT IN (SELECT job_id FROM auto_import_seen)`).run(folder.id);
  })();
}

export function autoImportToken(jobs: readonly Pick<AutoImportJob, 'id'>[]): string {
  return createHash('sha256').update(jobs.map(({ id }) => id).sort().join(',')).digest('hex');
}

export function autoImportAssignment(folder: AutoImportFolder): AutoImportAssignment {
  return { tagIds: folder.tagIds, collectionIds: folder.collectionIds, sourceAction: folder.sourceAction };
}
