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
      paused INTEGER NOT NULL DEFAULT 0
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
      error TEXT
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
  db.transaction(() => {
    const added = db.prepare('INSERT OR IGNORE INTO auto_import_settings VALUES (1, ?, 0)')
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
  })();
  initialized.add(db);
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
