import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AutoImportAssignment, AutoImportErrorEntry, AutoImportErrorKind, AutoImportErrorPage, AutoImportErrorQuery, AutoImportFolder } from '../shared/autoImport';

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
    CREATE TABLE IF NOT EXISTS auto_import_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folder_id TEXT NOT NULL,
      folder_path TEXT NOT NULL,
      file_path TEXT NOT NULL,
      error_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      job_id TEXT,
      occurred_at TEXT,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS auto_import_errors_folder ON auto_import_errors(folder_id, id);
    CREATE INDEX IF NOT EXISTS auto_import_errors_active ON auto_import_errors(folder_id, error_key) WHERE resolved_at IS NULL;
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
    // Older versions saved only the most recent error on the job, without a timestamp.
    db.prepare(`INSERT INTO auto_import_errors (folder_id, folder_path, file_path, error_key, kind, message, job_id)
      SELECT j.folder_id, j.folder_path, j.path,
        CASE WHEN j.source_state = 'error' THEN 'source:' ELSE 'job:' END || j.id,
        CASE WHEN j.source_state = 'error' THEN 'sources' WHEN j.state = 'blocked' THEN 'assignment' ELSE 'import' END,
        j.error, j.id
      FROM auto_import_jobs j WHERE j.error IS NOT NULL AND (j.state IN ('failed', 'blocked') OR j.source_state = 'error')
      AND NOT EXISTS (SELECT 1 FROM auto_import_errors e WHERE e.job_id = j.id
        AND e.error_key = (CASE WHEN j.source_state = 'error' THEN 'source:' ELSE 'job:' END || j.id)
        AND e.resolved_at IS NULL)`).run();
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
  db.prepare("UPDATE auto_import_errors SET resolved_at = ? WHERE folder_id = ? AND kind != 'sources' AND resolved_at IS NULL")
    .run(new Date().toISOString(), folderId);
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
  const retire = (job: AutoImportJob, message: string) => {
    if (job.state === 'queued') {
      recordAutoImportError(db, { folderId: folder.id, folderPath: job.folder_path, path: job.path,
        key: `job:${job.id}`, kind: 'changed', message, jobId: job.id });
    }
    obsolete.run(job.id);
    resolveAutoImportError(db, folder.id, `job:${job.id}`);
  };
  db.transaction(() => {
    for (const [filePath, job] of seen) {
      if (present.has(filePath)) continue;
      forget.run(folder.id, filePath);
      retire(job, 'Файл исчез до завершения импорта');
    }
    for (const file of files) {
      const previous = seen.get(file.path);
      if (previous?.signature === file.signature && previous.state !== 'obsolete') continue;
      if (previous) {
        forget.run(folder.id, file.path);
        retire(previous, 'Файл изменился после подтверждения');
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

type ErrorInput = {
  folderId: string; folderPath: string; path: string; key: string;
  kind: AutoImportErrorKind; message: string; jobId?: string;
};

export function recordAutoImportError(db: Database.Database, error: ErrorInput): void {
  db.transaction(() => {
    const active = db.prepare('SELECT message, kind FROM auto_import_errors WHERE folder_id = ? AND error_key = ? AND resolved_at IS NULL')
      .get(error.folderId, error.key) as { message: string; kind: AutoImportErrorKind } | undefined;
    if (active?.message === error.message && active.kind === error.kind) return;
    if (active) resolveAutoImportError(db, error.folderId, error.key);
    db.prepare(`INSERT INTO auto_import_errors (folder_id, folder_path, file_path, error_key, kind, message, job_id, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(error.folderId, error.folderPath, error.path, error.key,
      error.kind, error.message, error.jobId ?? null, new Date().toISOString());
  })();
}

export function resolveAutoImportError(db: Database.Database, folderId: string, key: string): void {
  db.prepare('UPDATE auto_import_errors SET resolved_at = ? WHERE folder_id = ? AND error_key = ? AND resolved_at IS NULL')
    .run(new Date().toISOString(), folderId, key);
}

export function resolveScanFileErrors(db: Database.Database, folderId: string, failedPaths: ReadonlySet<string>): void {
  const active = db.prepare("SELECT error_key, file_path FROM auto_import_errors WHERE folder_id = ? AND kind = 'scan-file' AND resolved_at IS NULL")
    .all(folderId) as Array<{ error_key: string; file_path: string }>;
  for (const error of active) {
    if (!failedPaths.has(error.file_path)) resolveAutoImportError(db, folderId, error.error_key);
  }
}

const ERROR_SELECT = `id, folder_id AS folderId, folder_path AS folderPath, file_path AS path,
  kind, message, job_id AS jobId, occurred_at AS occurredAt, resolved_at AS resolvedAt`;

export function getAutoImportError(db: Database.Database, id: number): AutoImportErrorEntry | undefined {
  return db.prepare(`SELECT ${ERROR_SELECT} FROM auto_import_errors WHERE id = ?`).get(id) as AutoImportErrorEntry | undefined;
}

export function getAutoImportErrorPage(db: Database.Database, query: AutoImportErrorQuery): AutoImportErrorPage {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (query.folderId) { where.push('folder_id = ?'); args.push(query.folderId); }
  if (query.activeOnly) where.push('resolved_at IS NULL');
  if (query.beforeId) { where.push('id < ?'); args.push(query.beforeId); }
  const entries = db.prepare(`SELECT ${ERROR_SELECT} FROM auto_import_errors
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 101`).all(...args) as AutoImportErrorEntry[];
  const hasMore = entries.length > 100;
  if (hasMore) entries.pop();
  return { entries, nextBeforeId: hasMore ? entries[entries.length - 1]!.id : null };
}

export function autoImportToken(jobs: readonly Pick<AutoImportJob, 'id'>[]): string {
  return createHash('sha256').update(jobs.map(({ id }) => id).sort().join(',')).digest('hex');
}

export function autoImportAssignment(folder: AutoImportFolder): AutoImportAssignment {
  return { tagIds: folder.tagIds, collectionIds: folder.collectionIds, sourceAction: folder.sourceAction };
}
