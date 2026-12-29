import { mkdir, rm } from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
    getVersion: () => '0.0.0-test'
  }
}));

import { closeLibraryDb, openLibraryDb } from '../db';
import { gallerySearchScope, listCardIdsAroundFromDb, listCardIdsFromDb } from '../libraryStorage';

function canOpenSqlite(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Database = require('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const sqliteOk = canOpenSqlite();
const tmpRoot = path.join(os.tmpdir(), `arc-list-card-ids-${process.pid}`);

describe.skipIf(!sqliteOk)('listCardIdsFromDb', () => {
  afterEach(() => {
    closeLibraryDb();
  });

  it('matches page order across date ties, scopes and tag intersections', async () => {
    try {
      const db = openLibraryDb(tmpRoot);
      db.exec(`
        INSERT INTO cards (id, type, added_at, original_rel, thumb_s_rel, thumb_m_rel, thumb_l_rel, is_deleted)
        WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<60)
        SELECT 'c'||i, 'image', printf('%04d', i%7), '', '', '', '', i%3=0 FROM seq;
        INSERT INTO card_tags (card_id, tag_id) VALUES ('c1','a'), ('c1','b'), ('c2','a'), ('c3','a');
      `);
      expect([...gallerySearchScope(db, { offset: 0, limit: 1, selectedTagIds: ['a'] })].sort()).toEqual(['c1','c2']);
      expect(gallerySearchScope(db, { offset: 0, limit: 1, moodboardCardIds: [] }).size).toBe(0);
      for (const direction of ['asc', 'desc'] as const) {
        for (const libraryScope of ['all', 'trash', 'untagged'] as const) {
          const params = { offset: 0, limit: 100, libraryScope, sort: { field: 'addedAt' as const, direction } };
          const ids = listCardIdsFromDb(tmpRoot, params);
          expect(ids.length).toBe(libraryScope === 'all' ? 40 : libraryScope === 'trash' ? 20 : 38);
          ids.forEach((id, i) => {
            expect(listCardIdsAroundFromDb(tmpRoot, params, id, 3)).toEqual(ids.slice(Math.max(0, i - 3), i + 4));
          });
        }
      }
      const params = { offset: 0, limit: 100 };
      expect(listCardIdsAroundFromDb(tmpRoot, params, 'c3', 2)).toEqual([]);
      expect(listCardIdsAroundFromDb(tmpRoot, params, 'c1', 0)).toEqual(['c1']);
      expect(listCardIdsFromDb(tmpRoot, { ...params, selectedTagIds: ['a'] })).toEqual(['c2', 'c1']);
      expect(listCardIdsFromDb(tmpRoot, { ...params, selectedTagIds: ['a', 'b'] })).toEqual(['c1']);
    } finally {
      closeLibraryDb();
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it.runIf(process.env.ARC_BENCH_GALLERY === '1')('benchmarks 100k gallery rows', async () => {
    try {
      const db = openLibraryDb(tmpRoot);
      db.exec(`
        INSERT INTO cards (id, type, added_at, original_rel, thumb_s_rel, thumb_m_rel, thumb_l_rel, is_deleted)
        WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<100000)
        SELECT 'c'||i, 'image', printf('%08d', i), '', '', '', '', i%10=0 FROM seq;
      `);
      const params = { offset: 0, limit: 100 };
      const oldPage = db.prepare('SELECT id FROM cards WHERE COALESCE(is_deleted,0)=0 ORDER BY added_at DESC LIMIT 100').pluck();
      const oldWindow = db.prepare(`WITH ordered AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY added_at DESC) AS rn FROM cards WHERE COALESCE(is_deleted,0)=0
      ), center AS (SELECT rn FROM ordered WHERE id = ?)
      SELECT o.id FROM ordered o INNER JOIN center ON 1=1
      WHERE o.rn BETWEEN center.rn - 5 AND center.rn + 5 ORDER BY o.rn`).pluck();
      function compare(name: string, previous: () => unknown[], current: () => unknown[]) {
        expect(current()).toEqual(previous());
        const median = (run: () => unknown[]) => Array.from({ length: 7 }, () => {
          const start = performance.now();
          run();
          return performance.now() - start;
        }).sort((a, b) => a - b)[3];
        console.info(name, { previousMs: median(previous), currentMs: median(current) });
      }
      compare('first 100 ids', () => oldPage.all(), () => listCardIdsFromDb(tmpRoot, params));
      compare('neighbors', () => oldWindow.all('c50001'), () => listCardIdsAroundFromDb(tmpRoot, params, 'c50001', 5));
    } finally {
      closeLibraryDb();
      await rm(tmpRoot, { recursive: true, force: true });
    }
  }, 60000);

  it('returns only ids in sort order and a window around the center', async () => {
    await mkdir(tmpRoot, { recursive: true });
    try {
      const db = openLibraryDb(tmpRoot);
      const insert = db.prepare(
        `INSERT INTO cards (id, type, added_at, original_rel, thumb_s_rel, thumb_m_rel, thumb_l_rel, is_deleted)
         VALUES (?, 'image', ?, ?, ?, ?, ?, 0)`
      );
      const ids = ['a', 'b', 'c', 'd', 'e'];
      ids.forEach((id, index) => {
        insert.run(
          id,
          `2026-01-0${index + 1}T00:00:00.000Z`,
          `cards/${id}/original.jpg`,
          `cards/${id}/thumb_s.webp`,
          `cards/${id}/thumb_m.webp`,
          `cards/${id}/thumb_l.webp`
        );
      });

      const sort = { field: 'addedAt' as const, direction: 'asc' as const };
      expect(
        listCardIdsFromDb(tmpRoot, { offset: 0, limit: 10, libraryScope: 'all', sort })
      ).toEqual(ids);
      expect(
        listCardIdsFromDb(tmpRoot, { offset: 1, limit: 2, libraryScope: 'all', sort })
      ).toEqual(['b', 'c']);
      expect(listCardIdsAroundFromDb(tmpRoot, { offset: 0, limit: 10, libraryScope: 'all', sort }, 'c', 1)).toEqual([
        'b',
        'c',
        'd'
      ]);
      expect(listCardIdsAroundFromDb(tmpRoot, { offset: 0, limit: 10, libraryScope: 'all', sort }, 'a', 2)).toEqual([
        'a',
        'b',
        'c'
      ]);
      expect(listCardIdsAroundFromDb(tmpRoot, { offset: 0, limit: 10, libraryScope: 'all', sort }, 'missing', 1)).toEqual(
        []
      );
    } finally {
      closeLibraryDb();
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
