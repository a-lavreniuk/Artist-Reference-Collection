import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type Database from 'better-sqlite3';
vi.mock('electron', () => ({ app: { getPath: () => 'profile' } }));
import { artVectorCorrection, artVectorTexts, countArtVectorProgress, getCachedArtVector, listArtVectorCandidates, loadArtVectors, loadReadyArtVectors, saveArtVectors, specializedLayers } from '../artVectorIndex';

const analysis = (style = 'anime') => JSON.stringify({ categories: [], medium: [], style: [style], technique: [], subjects: ['cat'], composition: ['low angle'], lighting: [], colors: [], mood: [] });
const complete = (style: number[]) => ({ style: Float32Array.from(style), subject: Float32Array.from([1, 0]), composition: Float32Array.from([0, 1]) });
function makeDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE cards(id TEXT PRIMARY KEY, type TEXT, is_deleted INTEGER); CREATE TABLE card_art_analysis(card_id TEXT PRIMARY KEY, version INTEGER, description_json TEXT); INSERT INTO cards VALUES ('a','image',0),('b','image',0),('deleted','image',1)");
  const db = raw as unknown as Database.Database;
  (db as unknown as { transaction: (fn: () => unknown) => () => unknown }).transaction = fn => () => {
    raw.exec('BEGIN'); try { const result = fn(); raw.exec('COMMIT'); return result; } catch (e) { raw.exec('ROLLBACK'); throw e; }
  };
  return { raw, db };
}
describe('art vector checkpoints', () => {
  it('reports zero progress before the first analysis on a fresh library', () => {
    const { raw, db } = makeDb();
    try {
      raw.exec('DROP TABLE card_art_analysis');
      expect(countArtVectorProgress(db, 'qwen')).toEqual({ indexed: 0, total: 0 });
    } finally {
      raw.close();
    }
  });

  it('resumes per model and ignores stale or deleted data', () => {
    const { raw, db } = makeDb();
    const add = raw.prepare('INSERT INTO card_art_analysis VALUES (?, 2, ?)');
    add.run('a', analysis()); add.run('b', analysis()); add.run('deleted', analysis());
    expect(listArtVectorCandidates(db, 'qwen', 10).map(x => x.cardId)).toEqual(['a', 'b']);
    expect(() => saveArtVectors(db, 'a', 'qwen', analysis(), { style: Float32Array.from([1, 0]) })).toThrow();
    expect(saveArtVectors(db, 'a', 'qwen', analysis(), complete([1, 0]))).toBe(true);
    expect(getCachedArtVector(db, 'qwen', 'anime')?.[0]).toBe(1);
    expect(getCachedArtVector(db, 'other', 'anime')).toBeUndefined();
    expect(listArtVectorCandidates(db, 'qwen', 10).map(x => x.cardId)).toEqual(['b']);
    expect(countArtVectorProgress(db, 'qwen')).toEqual({ indexed: 1, total: 2 });
    expect(loadReadyArtVectors(db, 'qwen').size).toBe(0);
    expect(listArtVectorCandidates(db, 'other', 10)).toHaveLength(2);
    expect(loadArtVectors(db, 'qwen').get('a')?.style?.[0]).toBe(1);
    raw.prepare('UPDATE card_art_analysis SET description_json=? WHERE card_id=?').run(analysis('sketch'), 'a');
    expect(getCachedArtVector(db, 'qwen', 'anime')?.[0]).toBe(1);
    expect(loadArtVectors(db, 'qwen').has('a')).toBe(false);
    expect(saveArtVectors(db, 'a', 'qwen', analysis(), { style: Float32Array.from([0, 1]) })).toBe(false);
    expect(listArtVectorCandidates(db, 'qwen', 10)).toHaveLength(2);
    expect(saveArtVectors(db, 'a', 'qwen', analysis('sketch'), complete([0, 1]))).toBe(true);
    expect(saveArtVectors(db, 'b', 'qwen', analysis(), complete([1, 0]))).toBe(true);
    expect(loadReadyArtVectors(db, 'qwen').size).toBe(2);
    raw.close();
  });
  it('checkpoints an empty analysis without manufacturing a vector', () => {
    const { raw, db } = makeDb();
    const empty = JSON.stringify({ categories: [], medium: [], style: [], technique: [], subjects: [], composition: [], lighting: [], colors: [], mood: [] });
    raw.prepare('INSERT INTO card_art_analysis VALUES (?, 2, ?)').run('a', empty);
    expect(Object.values(artVectorTexts(empty)).every(x => x === '')).toBe(true);
    expect(saveArtVectors(db, 'a', 'qwen', empty, {})).toBe(true);
    expect(listArtVectorCandidates(db, 'qwen', 10)).toHaveLength(0);
    expect(loadArtVectors(db, 'qwen').size).toBe(0);
    raw.close();
  });
  it('selects intent and falls back when layers or dimensions do not match', () => {
    expect(specializedLayers('акварельный скетч при контровом свете')).toEqual(['style', 'light_color']);
    expect(specializedLayers('вид сверху')).toEqual(['composition']);
    expect(specializedLayers('рисунок без аниме')).toEqual([]);
    expect(artVectorCorrection(Float32Array.from([1, 0]), undefined, ['style'], 0.3)).toBe(0);
    expect(artVectorCorrection(Float32Array.from([1, 0]), { style: Float32Array.from([1]) }, ['style'], 0.3)).toBe(0);
    expect(specializedLayers('аниме персонаж')).toEqual(['style', 'subject']);
    expect(artVectorCorrection(Float32Array.from([1, 0]), { style: Float32Array.from([1, 0]) }, ['style'], 0.3)).toBeCloseTo(0.04);
  });
});
