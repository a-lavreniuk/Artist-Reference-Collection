import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ predict: vi.fn() }));
vi.mock('../wdTagger', () => ({ WD_MODEL_REVISION: 'test-model', predictWdTags: m.predict }));
import { predictWdTagsCached } from '../wdPredictionCache';

describe('background WD prediction cache', () => {
  it('reuses unchanged content and recomputes when bytes or frame change', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'arc-wd-cache-'));
    const file = path.join(dir, 'image');
    const raw = new DatabaseSync(':memory:');
    raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE cards(id TEXT PRIMARY KEY); INSERT INTO cards VALUES ('a')");
    const db = raw as unknown as Database.Database;
    try {
      await writeFile(file, 'first');
      m.predict.mockReset().mockResolvedValue([{ name: 'solo', score: 0.8 }]);
      expect(await predictWdTagsCached(db, 'a', 0, 'profile', file)).toEqual([{ name: 'solo', score: 0.8 }]);
      await predictWdTagsCached(db, 'a', 0, 'profile', file);
      expect(m.predict).toHaveBeenCalledTimes(1);
      await writeFile(file, 'other'); // same length, so size is not a cache key
      await predictWdTagsCached(db, 'a', 0, 'profile', file);
      await predictWdTagsCached(db, 'a', 1, 'profile', file);
      expect(m.predict).toHaveBeenCalledTimes(3);
      raw.exec("DELETE FROM cards WHERE id='a'");
      expect(raw.prepare('SELECT count(*) AS n FROM card_wd_prediction_cache').get()).toMatchObject({ n: 0 });
    } finally { raw.close(); await rm(dir, { recursive: true, force: true }); }
  });

  it('does not cache predictions if the image changes during inference', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'arc-wd-change-'));
    const file = path.join(dir, 'image');
    const raw = new DatabaseSync(':memory:');
    raw.exec("CREATE TABLE cards(id TEXT PRIMARY KEY); INSERT INTO cards VALUES ('a')");
    try {
      await writeFile(file, 'before');
      m.predict.mockReset().mockImplementation(async () => { await writeFile(file, 'after'); return []; });
      await expect(predictWdTagsCached(raw as unknown as Database.Database, 'a', 0, 'profile', file)).rejects.toThrow('изменилось');
      expect(raw.prepare('SELECT count(*) AS n FROM card_wd_prediction_cache').get()).toMatchObject({ n: 0 });
    } finally { raw.close(); await rm(dir, { recursive: true, force: true }); }
  });
});
