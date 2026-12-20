import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoImportCommand, AutoImportSnapshot } from '../shared/autoImport';

const runtime = vi.hoisted(() => ({
  root: '',
  id: 'library-1',
  temp: '',
  legacy: null as string | null,
  handlers: new Map<string, (...args: never[]) => Promise<unknown>>(),
  trash: vi.fn(async (_file: string) => undefined)
}));

vi.mock('electron', () => ({
  app: { getPath: () => runtime.temp, getVersion: () => '0.0.0-test' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (name: string, handler: never) => runtime.handlers.set(name, handler) },
  shell: { trashItem: runtime.trash }
}));
vi.mock('../appPreferences', () => ({
  readAppPreferencesSync: () => ({}),
  resolveAutoImportForLibraryId: () => ({ enabled: !!runtime.legacy, folderPath: runtime.legacy, sourceFilesAction: 'ask' })
}));
vi.mock('../libraryRootConfig', () => ({
  readLibraryRootSync: () => runtime.root,
  readParentLibraryPathSync: () => runtime.temp
}));
vi.mock('../librarySessionSnapshot', () => ({
  getActiveLibraryEntry: () => ({ id: runtime.id }),
  readLibraryRootConfigSync: () => ({})
}));
vi.mock('../maintenanceLock', () => ({ isMaintenanceLocked: () => false }));
vi.mock('../storage/tagCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../storage/tagCatalog')>(),
  filterVisibleTagIds: (ids: string[]) => ids.filter((id) => id === 'tag-1')
}));
vi.mock('../ipcAi', () => ({ queueCardsForIndexing: vi.fn() }));
vi.mock('../ipcDuplicates', () => ({ triggerDuplicateScanAfterImport: vi.fn() }));
vi.mock('../libraryHistory', () => ({ appendHistory: vi.fn() }));
vi.mock('../duplicateScanService', () => ({
  isExactDuplicateIncomingFile: async (_root: string, filePath: string) => path.basename(filePath) === 'existing.png'
}));

import { registerAutoImportIpc, rescanAutoImportFolder, stopAutoImportWatcher } from '../autoImportWatcher';
import { closeLibraryDb, openLibraryDb } from '../storage/db';
import { closeTagCatalogDb } from '../storage/tagCatalog';

function supportsSqlite(): boolean {
  try {
    new Database(':memory:').close();
    return true;
  } catch {
    return false;
  }
}

async function action(command: AutoImportCommand): Promise<{ ok: boolean; error?: string }> {
  const handler = runtime.handlers.get('arc:auto-import-action') as
    ((event: null, request: AutoImportCommand & { libraryId: string }) => Promise<{ ok: boolean; error?: string }>);
  return handler(null, { ...command, libraryId: runtime.id });
}

async function snapshot(): Promise<AutoImportSnapshot> {
  const handler = runtime.handlers.get('arc:auto-import-snapshot') as (() => Promise<AutoImportSnapshot>);
  return handler();
}

async function makeImage(destination: string): Promise<void> {
  const image = await sharp({ create: { width: 48, height: 48, channels: 3, background: '#334499' } }).png().toBuffer();
  await writeFile(destination, image);
  const old = new Date(Date.now() - 10_000);
  await utimes(destination, old, old);
}

async function configure(source: string, sourceAction: 'keep' | 'ask' | 'trash' = 'keep'): Promise<void> {
  const result = await action({
    type: 'save-folder',
    folder: { path: source, enabled: true, sourceAction, tagIds: ['tag-1'], collectionIds: ['collection-1'] }
  });
  expect(result).toEqual({ ok: true });
}

function cards() {
  const db = openLibraryDb(runtime.root);
  return db.prepare('SELECT id FROM cards ORDER BY rowid').all();
}

async function confirmPending() {
  return action({
    type: 'confirm',
    folders: (await snapshot()).folders.map(({ id, pendingToken }) => ({ id, token: pendingToken }))
  });
}

describe.skipIf(!supportsSqlite())('auto-import across filesystem, queue and cards', () => {
  beforeEach(async () => {
    runtime.temp = await mkdtemp(path.join(os.tmpdir(), 'arc-auto-import-'));
    runtime.root = path.join(runtime.temp, 'library');
    runtime.id = 'library-1';
    runtime.legacy = null;
    runtime.trash.mockClear();
    await mkdir(runtime.root);
    openLibraryDb(runtime.root).prepare(`INSERT INTO collections (id, name, created_at)
      VALUES ('collection-1', 'Test', '2026-12-17')`).run();
    registerAutoImportIpc();
  });

  afterEach(async () => {
    stopAutoImportWatcher();
    closeLibraryDb();
    closeTagCatalogDb();
    await rm(runtime.temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });

  it('confirms two folders, preserves identical copies and applies the saved assignments', async () => {
    const first = path.join(runtime.temp, 'first');
    const second = path.join(runtime.temp, 'second');
    await Promise.all([mkdir(first), mkdir(second)]);
    await Promise.all([makeImage(path.join(first, 'a.png')), makeImage(path.join(second, 'a.png'))]);
    await configure(first);
    await configure(second);
    await vi.waitFor(async () => expect((await snapshot()).folders.map(({ pending }) => pending)).toEqual([1, 1]), { timeout: 6000 });
    expect(cards()).toHaveLength(0);

    expect(await action({ type: 'pause' })).toEqual({ ok: true });
    expect(await confirmPending()).toEqual({ ok: true });
    const firstFolder = (await snapshot()).folders[0]!;
    expect(await action({ type: 'save-folder', folder: { ...firstFolder, tagIds: [], name: 'Новое имя' } })).toEqual({ ok: true });
    expect((await snapshot()).folders[0]?.name).toBe('Новое имя');
    expect((await snapshot()).progress).toEqual({ current: 0, total: 2 });
    expect(await action({ type: 'set-folder-enabled', id: firstFolder.id, enabled: false })).toEqual({ ok: true });
    expect((await snapshot()).folders.map(({ enabled }) => enabled)).toEqual([false, true]);
    expect(await action({ type: 'set-folder-enabled', id: firstFolder.id, enabled: true })).toEqual({ ok: true });
    expect(cards()).toHaveLength(0);

    stopAutoImportWatcher();
    closeLibraryDb();
    await rescanAutoImportFolder();
    expect((await snapshot()).paused).toBe(true);
    expect(await action({ type: 'resume' })).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 6000 });
    const db = openLibraryDb(runtime.root);
    expect(db.prepare('SELECT tag_id FROM card_tags').all()).toEqual([{ tag_id: 'tag-1' }, { tag_id: 'tag-1' }]);
    expect(db.prepare('SELECT collection_id FROM card_collections').all()).toEqual([
      { collection_id: 'collection-1' }, { collection_id: 'collection-1' }
    ]);
    await rescanAutoImportFolder();
    expect((await snapshot()).folders.map(({ pending }) => pending)).toEqual([0, 0]);
  }, 15_000);

  it('keeps cancelled items out of automatic scans and rejects stale confirmation', async () => {
    const source = path.join(runtime.temp, 'source');
    await mkdir(source);
    await makeImage(path.join(source, 'one.png'));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    const original = (await snapshot()).folders[0]!;
    await makeImage(path.join(source, 'two.png'));
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(2), { timeout: 6000 });
    expect(await action({ type: 'confirm', folders: [{ id: original.id, token: original.pendingToken }] }))
      .toMatchObject({ ok: false });
    await action({ type: 'pause' });
    expect(await confirmPending()).toEqual({ ok: true });
    await action({ type: 'cancel' });
    await rescanAutoImportFolder();
    expect((await snapshot()).folders[0]?.pending).toBe(0);
    expect(cards()).toHaveLength(0);
    expect(await action({ type: 'scan', ids: [original.id] })).toEqual({ ok: true });
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(2));
  }, 15_000);

  it('keeps a replacement file at the original path when cleanup was requested', async () => {
    const source = path.join(runtime.temp, 'source');
    await mkdir(source);
    const original = path.join(source, 'one.png');
    await makeImage(original);
    await configure(source, 'ask');
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(async () => expect((await snapshot()).sourceRequests).toHaveLength(1), { timeout: 6000 });
    const request = (await snapshot()).sourceRequests[0]!;
    await rename(original, path.join(source, 'old.backup'));
    await writeFile(original, 'replacement');
    expect(await action({ type: 'sources', folderId: request.folderId, path: request.path, token: request.token, action: 'trash' }))
      .toEqual({ ok: true });
    await vi.waitFor(async () => expect((await snapshot()).recentErrors[0]?.message).toContain('Исходник изменился'));
    expect(runtime.trash).not.toHaveBeenCalled();
  }, 15_000);

  it('migrates the single source and only previews new direct files', async () => {
    const source = path.join(runtime.temp, 'legacy');
    runtime.legacy = source;
    await mkdir(path.join(source, 'nested'), { recursive: true });
    await Promise.all([
      makeImage(path.join(source, 'existing.png')),
      makeImage(path.join(source, 'new.png')),
      makeImage(path.join(source, 'nested', 'nested.png'))
    ]);
    await rescanAutoImportFolder();
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    expect((await snapshot()).folders[0]).toMatchObject({ path: source, sourceAction: 'ask', imported: 0 });
    expect(cards()).toHaveLength(0);
  }, 12_000);

  it('can confirm more than 500 files and restore the queue only in its owning library', async () => {
    const firstRoot = runtime.root;
    const secondRoot = path.join(runtime.temp, 'other-library');
    const source = path.join(runtime.temp, 'many');
    await Promise.all([mkdir(secondRoot), mkdir(source)]);
    for (let offset = 0; offset < 510; offset += 64) {
      await Promise.all(Array.from({ length: Math.min(64, 510 - offset) }, (_, index) =>
        writeFile(path.join(source, `${offset + index}.png`), 'test fixture')));
    }
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(510), { timeout: 8000 });
    await action({ type: 'pause' });
    expect(await confirmPending()).toEqual({ ok: true });

    runtime.id = 'library-2';
    runtime.root = secondRoot;
    expect(await snapshot()).toMatchObject({ libraryId: 'library-2', folders: [] });
    expect(cards()).toHaveLength(0);
    runtime.id = 'library-1';
    runtime.root = firstRoot;
    expect((await snapshot()).folders[0]?.queued).toBe(510);
    expect((await snapshot()).paused).toBe(true);
    expect(cards()).toHaveLength(0);
  }, 20_000);

  it('waits for a source to return without treating its retained original as new', async () => {
    const source = path.join(runtime.temp, 'removable');
    const offline = path.join(runtime.temp, 'offline');
    await mkdir(source);
    await makeImage(path.join(source, 'one.png'));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
    stopAutoImportWatcher();
    await rename(source, offline);
    await rescanAutoImportFolder();
    expect((await snapshot()).folders[0]?.available).toBe(false);
    await rename(offline, source);
    await rescanAutoImportFolder();
    expect((await snapshot()).folders[0]).toMatchObject({ available: true, pending: 0 });
    expect(cards()).toHaveLength(1);
  }, 15_000);

  it('keeps cancelled review files pending and defers confirmation for the running ARC session', async () => {
    runtime.id = 'library-review';
    const source = path.join(runtime.temp, 'pending-review');
    await mkdir(source);
    await makeImage(path.join(source, 'one.png'));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pendingNames).toEqual(['one.png']), { timeout: 6000 });
    expect(await action({ type: 'defer-review' })).toEqual({ ok: true });
    stopAutoImportWatcher();
    await rescanAutoImportFolder();
    expect(await snapshot()).toMatchObject({ reviewDeferred: true, folders: [{ pending: 1, queued: 0 }] });
    expect(await confirmPending()).toMatchObject({ ok: false });
    expect(cards()).toHaveLength(0);
  }, 12_000);
});
