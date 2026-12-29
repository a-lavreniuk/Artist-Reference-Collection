import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { completeAutoTag, countPendingAutoTags, enqueueAutoTag, getAutoTagGeneration, listPendingAutoTags } from '../autoTagQueue';

describe('resumable auto-tag queue', () => {
  it('deduplicates work, retains failures until completion, and skips deleted cards', () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE cards(id TEXT PRIMARY KEY, is_deleted INTEGER, type TEXT); INSERT INTO cards VALUES ('a',0,'image'),('b',0,'image'),('c',1,'image'),('v',0,'video')");
    const db = raw as unknown as Database.Database;
    enqueueAutoTag(db, 'a', 'image'); enqueueAutoTag(db, 'a', 'image'); enqueueAutoTag(db, 'b', 'image'); enqueueAutoTag(db, 'c', 'image'); enqueueAutoTag(db, 'v', 'image'); enqueueAutoTag(db, 'missing');
    expect(countPendingAutoTags(db)).toBe(2);
    expect(new Set(listPendingAutoTags(db, 10))).toEqual(new Set(['a', 'b']));
    const oldGeneration = getAutoTagGeneration(db, 'a')!;
    enqueueAutoTag(db, 'a');
    completeAutoTag(db, 'a', oldGeneration);
    expect(countPendingAutoTags(db)).toBe(2);
    completeAutoTag(db, 'a', getAutoTagGeneration(db, 'a')!);
    expect(listPendingAutoTags(db, 10)).toEqual(['b']);
    enqueueAutoTag(db, 'v');
    expect(countPendingAutoTags(db)).toBe(2);
    completeAutoTag(db, 'v', getAutoTagGeneration(db, 'v')!);
    raw.exec("UPDATE cards SET is_deleted=1 WHERE id='b'");
    expect(countPendingAutoTags(db)).toBe(0);
    raw.exec("UPDATE cards SET is_deleted=0 WHERE id='b'");
    expect(listPendingAutoTags(db, 10)).toEqual(['b']);
    raw.exec("DELETE FROM cards WHERE id='b'");
    expect(countPendingAutoTags(db)).toBe(0);
    raw.close();
  });
  it('retains pending jobs across database reopen', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'arc-tags-queue-'));
    try {
      const file = path.join(dir, 'index.db');
      const first = new DatabaseSync(file);
      first.exec("CREATE TABLE cards(id TEXT PRIMARY KEY, is_deleted INTEGER, type TEXT); INSERT INTO cards VALUES ('a',0,'image')");
      enqueueAutoTag(first as unknown as Database.Database, 'a');
      first.close();
      const second = new DatabaseSync(file);
      expect(listPendingAutoTags(second as unknown as Database.Database, 10)).toEqual(['a']);
      completeAutoTag(second as unknown as Database.Database, 'a', getAutoTagGeneration(second as unknown as Database.Database, 'a')!);
      second.close();
      const third = new DatabaseSync(file);
      expect(countPendingAutoTags(third as unknown as Database.Database)).toBe(0);
      third.close();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
