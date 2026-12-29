import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type Database from 'better-sqlite3';
import { predictWdTags, WD_MODEL_REVISION, type WdPrediction } from './wdTagger';

const CACHE_VERSION = `${WD_MODEL_REVISION}:preprocess-1:threshold-0.55`;

function ensureSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS card_wd_prediction_cache (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    frame_index INTEGER NOT NULL, version TEXT NOT NULL, source_hash TEXT NOT NULL,
    predictions_json TEXT NOT NULL, PRIMARY KEY(card_id, frame_index)
  )`);
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

function parseCached(raw: string): WdPrediction[] | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data) || !data.every(x => x && typeof x.name === 'string' && typeof x.score === 'number' && Number.isFinite(x.score) && x.score >= 0.55 && x.score <= 1)) return null;
    return data as WdPrediction[];
  } catch { return null; }
}

/** Hash contents, not timestamp or path; a changed file can never reuse old predictions. */
export async function predictWdTagsCached(db: Database.Database, cardId: string, frameIndex: number, userData: string, imagePath: string): Promise<WdPrediction[]> {
  const sourceHash = await fileHash(imagePath);
  try {
    ensureSchema(db);
    const row = db.prepare('SELECT predictions_json FROM card_wd_prediction_cache WHERE card_id=? AND frame_index=? AND version=? AND source_hash=?')
      .get(cardId, frameIndex, CACHE_VERSION, sourceHash) as { predictions_json: string } | undefined;
    if (row) {
      const cached = parseCached(row.predictions_json);
      if (cached) return cached;
    }
  } catch { /* A cache failure must not block inference. */ }
  const predictions = await predictWdTags(userData, imagePath);
  if (await fileHash(imagePath) !== sourceHash) throw new Error('Изображение изменилось во время анализа WD Tagger.');
  try {
    ensureSchema(db);
    db.prepare(`INSERT INTO card_wd_prediction_cache(card_id,frame_index,version,source_hash,predictions_json) VALUES(?,?,?,?,?)
      ON CONFLICT(card_id,frame_index) DO UPDATE SET version=excluded.version,source_hash=excluded.source_hash,predictions_json=excluded.predictions_json`)
      .run(cardId, frameIndex, CACHE_VERSION, sourceHash, JSON.stringify(predictions));
  } catch { /* Do not lose a valid result if the cache cannot be saved. */ }
  return predictions;
}
