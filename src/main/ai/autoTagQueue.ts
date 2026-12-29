import type Database from 'better-sqlite3';

function ensureSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS card_autotag_jobs (
    card_id TEXT PRIMARY KEY NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    enqueued_at TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1
  )`);
  const columns = db.prepare('PRAGMA table_info(card_autotag_jobs)').all() as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'generation')) db.exec('ALTER TABLE card_autotag_jobs ADD COLUMN generation INTEGER NOT NULL DEFAULT 1');
}

export function enqueueAutoTag(db: Database.Database, cardId: string, type?: 'image' | 'video'): void {
  ensureSchema(db);
  db.prepare(`INSERT INTO card_autotag_jobs(card_id,enqueued_at) SELECT id,? FROM cards WHERE id=? AND is_deleted=0 AND (? IS NULL OR type=?)
    ON CONFLICT(card_id) DO UPDATE SET enqueued_at=excluded.enqueued_at, generation=card_autotag_jobs.generation+1`)
    .run(new Date().toISOString(), cardId, type ?? null, type ?? null);
}

export function getAutoTagGeneration(db: Database.Database, cardId: string): number | null {
  ensureSchema(db);
  const row = db.prepare('SELECT generation FROM card_autotag_jobs WHERE card_id=?').get(cardId) as { generation: number } | undefined;
  return row?.generation ?? null;
}

export function completeAutoTag(db: Database.Database, cardId: string, generation: number): void {
  ensureSchema(db);
  db.prepare('DELETE FROM card_autotag_jobs WHERE card_id=? AND generation=?').run(cardId, generation);
}

export function listPendingAutoTags(db: Database.Database, limit: number): string[] {
  ensureSchema(db);
  return (db.prepare(`SELECT j.card_id FROM card_autotag_jobs j JOIN cards c ON c.id=j.card_id
    WHERE c.is_deleted=0 ORDER BY j.enqueued_at,j.card_id LIMIT ?`).all(limit) as Array<{ card_id: string }>).map(x => x.card_id);
}

export function countPendingAutoTags(db: Database.Database): number {
  ensureSchema(db);
  return (db.prepare('SELECT COUNT(*) AS n FROM card_autotag_jobs j JOIN cards c ON c.id=j.card_id WHERE c.is_deleted=0').get() as { n: number }).n;
}
