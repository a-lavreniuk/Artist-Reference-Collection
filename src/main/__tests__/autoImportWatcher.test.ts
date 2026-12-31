import { access, mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AutoImportCommand, AutoImportErrorPage, AutoImportErrorQuery, AutoImportSnapshot } from '../shared/autoImport';

const runtime = vi.hoisted(() => ({
  root: '',
  id: 'library-1',
  temp: '',
  legacy: null as string | null,
  libraries: [] as Array<{ id: string; name: string; path: string }>,
  handlers: new Map<string, (...args: never[]) => Promise<unknown>>(),
  trash: vi.fn(async (_file: string) => undefined),
  openPath: vi.fn(async (_folder: string) => ''),
  diskChecks: 0,
  failDiskCheck: 0,
  visibleTags: ['tag-1'],
  importGate: null as Promise<void> | null,
  importCalls: 0,
  failNextImport: false
}));

vi.mock('../arcIpc', async () => ({ arcIpc: (await import('electron')).ipcMain }));
vi.mock('electron', () => ({
  app: { getPath: () => runtime.temp, getVersion: () => '0.0.0-test' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (name: string, handler: never) => runtime.handlers.set(name, handler) },
  shell: { trashItem: runtime.trash, openPath: runtime.openPath }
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
  readLibraryRootConfigSync: () => ({ parentPath: runtime.libraries.length ? runtime.temp : undefined, libraries: runtime.libraries })
}));
vi.mock('../maintenanceLock', () => ({ isMaintenanceLocked: () => false }));
vi.mock('../storage/tagCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../storage/tagCatalog')>(),
  filterVisibleTagIds: (ids: string[]) => ids.filter((id) => runtime.visibleTags.includes(id))
}));
vi.mock('../storage/diskSpace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../storage/diskSpace')>();
  return {
    ...actual,
    assertEnoughDiskSpace: async (root: string, bytes: number) => {
      runtime.diskChecks += 1;
      if (runtime.diskChecks === runtime.failDiskCheck) throw new Error('Недостаточно места на диске');
      await actual.assertEnoughDiskSpace(root, bytes);
    }
  };
});
vi.mock('../storage/libraryStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../storage/libraryStorage')>();
  return {
    ...actual,
    importMediaFile: async (...args: Parameters<typeof actual.importMediaFile>) => {
      runtime.importCalls += 1;
      if (runtime.failNextImport) {
        runtime.failNextImport = false;
        return { ok: false as const, error: 'Временная ошибка чтения' };
      }
      const gate = runtime.importGate;
      if (gate) await gate;
      return actual.importMediaFile(...args);
    }
  };
});
vi.mock('../ipcAi', () => ({ queueCardsForIndexing: vi.fn() }));
vi.mock('../ipcDuplicates', () => ({ triggerDuplicateScanAfterImport: vi.fn() }));
vi.mock('../libraryHistory', () => ({ appendHistory: vi.fn() }));
vi.mock('../duplicateScanService', () => ({
  isExactDuplicateIncomingFile: async (_root: string, filePath: string) => path.basename(filePath) === 'existing.png'
}));

import { registerAutoImportIpc, rescanAutoImportFolder, stopAutoImportWatcher } from '../autoImportWatcher';
import { closeLibraryDb, openLibraryDb } from '../storage/db';
import { closeTagCatalogDb, listAllCatalogTags, upsertCatalogCategory, upsertCatalogTag } from '../storage/tagCatalog';
import { recordAutoImportError, resolveAutoImportError, saveAutoImportFolder } from '../storage/autoImportStore';
import { resolveFfmpegExecutable } from '../ffmpeg';
import { registerAutoImportTools } from '../mcp/tools/autoImportTools';
import { createMcpRegisterContext } from '../mcp/tools/registerContext';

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

async function errorPage(query: Omit<AutoImportErrorQuery, 'libraryId'> = {}): Promise<AutoImportErrorPage> {
  const handler = runtime.handlers.get('arc:auto-import-errors') as
    ((event: null, request: AutoImportErrorQuery) => Promise<AutoImportErrorPage>);
  return handler(null, { libraryId: runtime.id, ...query });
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
    folders: (await snapshot()).folders.filter((folder) => folder.enabled && folder.available &&
      !folder.invalidAssignment && !folder.reviewDeferred && folder.pending > 0).map(({ id, pendingToken }) => ({ id, token: pendingToken }))
  });
}

describe.skipIf(!supportsSqlite())('auto-import across filesystem, queue and cards', () => {
  beforeEach(async () => {
    // libvips can retain an open Windows handle for decoded WebP fixtures.
    sharp.cache(false);
    runtime.temp = await mkdtemp(path.join(os.tmpdir(), 'arc-auto-import-'));
    runtime.root = path.join(runtime.temp, 'library');
    runtime.id = 'library-1';
    runtime.legacy = null;
    runtime.libraries = [];
    runtime.trash.mockReset().mockImplementation(async () => undefined);
    runtime.openPath.mockReset().mockImplementation(async () => '');
    runtime.diskChecks = 0;
    runtime.failDiskCheck = 0;
    runtime.visibleTags = ['tag-1'];
    runtime.importGate = null;
    runtime.importCalls = 0;
    runtime.failNextImport = false;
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
  }, 15_000);

  it('confirms two folders, preserves identical copies and applies the saved assignments', async () => {
    runtime.libraries = [{ id: runtime.id, name: 'Active library', path: runtime.root }];
    upsertCatalogCategory({ id: 'category-1', name: 'Test category', colorHex: '#123456', weight: 'neutral',
      sortIndex: 0, createdAt: '2026-12-17' });
    upsertCatalogTag({ id: 'tag-1', categoryId: 'category-1', name: 'Test tag', usageCount: 0 });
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
    await vi.waitFor(() => expect(listAllCatalogTags()).toMatchObject([{ id: 'tag-1', usageCount: 2 }]));
    expect(db.prepare('SELECT collection_id FROM card_collections').all()).toEqual([
      { collection_id: 'collection-1' }, { collection_id: 'collection-1' }
    ]);
    await rescanAutoImportFolder();
    expect((await snapshot()).folders.map(({ pending }) => pending)).toEqual([0, 0]);
  }, 15_000);

  it('rejects a physical source inside an inactive library registered through a junction', async () => {
    const inactiveRoot = path.join(runtime.temp, 'inactive');
    const source = path.join(inactiveRoot, 'cards');
    const alias = path.join(runtime.temp, 'inactive-alias');
    await mkdir(source, { recursive: true });
    await symlink(inactiveRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
    runtime.libraries = [{ id: 'other', name: 'Inactive library', path: alias }];
    expect(await action({ type: 'save-folder', folder: {
      path: source, enabled: true, sourceAction: 'trash', tagIds: [], collectionIds: []
    } })).toMatchObject({ ok: false, error: 'Выберите другую папку. ARC уже использует этот путь для хранения файлов' });
    expect((await snapshot()).folders).toHaveLength(0);
    expect(runtime.trash).not.toHaveBeenCalled();
  });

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
    const failed = (await errorPage({ activeOnly: true })).entries.find((entry) => entry.kind === 'sources')!;
    expect(await action({ type: 'retry-error', errorId: failed.id })).toEqual({ ok: true });
    await vi.waitFor(async () => expect((await errorPage({ activeOnly: true })).entries.some((entry) =>
      entry.kind === 'sources' && entry.id !== failed.id)).toBe(true), { timeout: 6000 });
    expect(await readFile(original, 'utf8')).toBe('replacement');
    expect(runtime.trash).not.toHaveBeenCalled();
  }, 15_000);

  it('records a confirmed file that changes before it can be imported', async () => {
    const source = path.join(runtime.temp, 'changed-file');
    await mkdir(source);
    const file = path.join(source, 'one.png');
    await makeImage(file);
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    await action({ type: 'pause' });
    await confirmPending();
    await rename(file, path.join(source, 'backup.old'));
    await makeImage(file);
    await rescanAutoImportFolder();
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    const records = (await errorPage()).entries;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ kind: 'changed', path: file, message: 'Файл изменился после подтверждения' });
    expect(records[0]?.resolvedAt).toBeTruthy();
    expect(cards()).toHaveLength(0);
    await confirmPending();
    await action({ type: 'resume' });
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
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
    const sample = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#334499' } }).png().toBuffer();
    for (let offset = 0; offset < 510; offset += 64) {
      await Promise.all(Array.from({ length: Math.min(64, 510 - offset) }, (_, index) =>
        writeFile(path.join(source, `${offset + index}.png`), sample)));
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
    await rescanAutoImportFolder();
    expect(await action({ type: 'resume' })).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(510), { timeout: 180_000, interval: 500 });
    expect((await snapshot()).progress).toBeNull();
    expect((await snapshot()).folders[0]).toMatchObject({ imported: 510, failed: 0, queued: 0 });
  }, 200_000);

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
    await rescanAutoImportFolder();
    expect((await errorPage({ activeOnly: true })).entries).toMatchObject([{ kind: 'scan-folder', path: source, resolvedAt: null }]);
    await rename(offline, source);
    await rescanAutoImportFolder();
    expect((await snapshot()).folders[0]).toMatchObject({ available: true, pending: 0 });
    expect((await errorPage({ activeOnly: true })).entries).toHaveLength(0);
    expect((await errorPage()).entries[0]?.resolvedAt).toBeTruthy();
    expect(cards()).toHaveLength(1);
  }, 15_000);

  it('keeps cancelled review files pending and defers confirmation for the running ARC session', async () => {
    runtime.id = 'library-review';
    const source = path.join(runtime.temp, 'pending-review');
    await mkdir(source);
    await makeImage(path.join(source, 'one.png'));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pendingNames).toEqual(['one.png']), { timeout: 6000 });
    const folder = (await snapshot()).folders[0]!;
    expect(await action({ type: 'defer-review', ids: [folder.id] })).toEqual({ ok: true });
    stopAutoImportWatcher();
    await rescanAutoImportFolder();
    expect(await snapshot()).toMatchObject({ folders: [{ reviewDeferred: true, pending: 1, queued: 0 }] });
    expect(await action({ type: 'confirm', folders: [{ id: folder.id, token: folder.pendingToken }] })).toMatchObject({ ok: false });
    expect(cards()).toHaveLength(0);
  }, 12_000);

  it('reoffers a deferred folder after its toggle, manual rescan or global toggle is used', async () => {
    const first = path.join(runtime.temp, 'first');
    const second = path.join(runtime.temp, 'second');
    await Promise.all([mkdir(first), mkdir(second)]);
    await Promise.all([makeImage(path.join(first, 'one.png')), makeImage(path.join(second, 'two.png'))]);
    await configure(first);
    await configure(second);
    await vi.waitFor(async () => expect((await snapshot()).folders.map((folder) => folder.pending)).toEqual([1, 1]), { timeout: 6000 });
    const [one, two] = (await snapshot()).folders;
    const ids = [one!.id, two!.id];
    expect(await action({ type: 'defer-review', ids })).toEqual({ ok: true });
    await rescanAutoImportFolder();
    expect((await snapshot()).folders.map((folder) => folder.reviewDeferred)).toEqual([true, true]);
    await action({ type: 'set-folder-enabled', id: one!.id, enabled: false });
    await action({ type: 'set-folder-enabled', id: one!.id, enabled: true });
    await vi.waitFor(async () => expect((await snapshot()).folders.map((folder) => folder.reviewDeferred)).toEqual([false, true]));
    expect(await action({ type: 'confirm', folders: [{ id: two!.id, token: two!.pendingToken }] })).toMatchObject({ ok: false });
    await action({ type: 'defer-review', ids: [one!.id] });
    await rm(path.join(first, 'one.png'));
    await makeImage(path.join(first, 'new.png'));
    expect(await action({ type: 'scan', ids: [one!.id] })).toEqual({ ok: true });
    await vi.waitFor(async () => expect((await snapshot()).folders[0]).toMatchObject({
      pendingNames: ['new.png'], reviewDeferred: false
    }), { timeout: 6000 });
    expect((await snapshot()).folders[1]?.reviewDeferred).toBe(true);
    await action({ type: 'defer-review', ids: [one!.id] });
    await action({ type: 'enable', enabled: false });
    await action({ type: 'enable', enabled: true });
    await vi.waitFor(async () => expect((await snapshot()).folders.map((folder) => folder.reviewDeferred)).toEqual([false, false]));
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 6000 });
  }, 20_000);

  it('opens the configured folder by ID and reports an unavailable directory', async () => {
    const source = path.join(runtime.temp, 'open-folder');
    await mkdir(source);
    await configure(source);
    const id = (await snapshot()).folders[0]!.id;
    expect(await action({ type: 'open-folder', id })).toEqual({ ok: true });
    expect(runtime.openPath).toHaveBeenCalledWith(source);
    await rename(source, path.join(runtime.temp, 'offline'));
    expect(await action({ type: 'open-folder', id })).toMatchObject({ ok: false, error: 'Папка недоступна' });
    expect(runtime.openPath).toHaveBeenCalledTimes(1);
  });

  it('exposes auto-import folder CRUD through MCP and preserves paths, files and unspecified settings', async () => {
    const source = path.join(runtime.temp, 'mcp-source');
    const replacement = path.join(runtime.temp, 'mcp-replacement');
    await Promise.all([mkdir(source), mkdir(replacement)]);
    await makeImage(path.join(source, 'one.png'));
    let mcpEnabled = true;
    const server = new McpServer({ name: 'test-arc', version: '1.0.0' });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    registerAutoImportTools(createMcpRegisterContext(server, {
      getAppVersion: () => '1.0.0', getPlatform: () => process.platform,
      getLibraryRoot: () => runtime.root, isMcpEnabled: () => mcpEnabled, assertWritable: () => undefined
    }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    async function call(name: string, args: Record<string, unknown> = {}) {
      return client.callTool({ name, arguments: args });
    }
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
        'arc_list_auto_import_folders', 'arc_create_auto_import_folder',
        'arc_update_auto_import_folder', 'arc_delete_auto_import_folder'
      ]);
      const created = await call('arc_create_auto_import_folder', {
        path: source, name: 'Author', tagIds: ['tag-1'], collectionIds: ['collection-1']
      });
      expect(created.isError).toBeFalsy();
      const id = (await snapshot()).folders[0]!.id;
      expect((await snapshot()).folders[0]).toMatchObject({
        path: source, name: 'Author', sourceAction: 'ask', tagIds: ['tag-1'], collectionIds: ['collection-1']
      });
      const list = await call('arc_list_auto_import_folders');
      expect(JSON.stringify(list.content)).toContain(id);
      expect(JSON.stringify(list.content)).not.toContain('pendingToken');
      expect((await call('arc_update_auto_import_folder', { folderId: id, tagIds: ['missing'] })).isError).toBe(true);
      expect((await call('arc_update_auto_import_folder', { folderId: id, path: replacement, name: 'New author' })).isError).toBeFalsy();
      expect((await snapshot()).folders[0]).toMatchObject({
        path: replacement, name: 'New author', tagIds: ['tag-1'], collectionIds: ['collection-1'], sourceAction: 'ask'
      });
      expect((await call('arc_update_auto_import_folder', { folderId: id, tagIds: [], enabled: false })).isError).toBeFalsy();
      expect((await snapshot()).folders[0]).toMatchObject({ enabled: false, tagIds: [], collectionIds: ['collection-1'] });
      mcpEnabled = false;
      expect((await call('arc_delete_auto_import_folder', { folderId: id })).isError).toBe(true);
      mcpEnabled = true;
      expect((await call('arc_delete_auto_import_folder', { folderId: id })).isError).toBeFalsy();
      expect((await snapshot()).folders).toHaveLength(0);
      expect(cards()).toHaveLength(0);
      await access(path.join(source, 'one.png'));
      await access(replacement);
    } finally {
      await client.close();
      await server.close();
    }
  }, 15_000);

  it('only watches enabled direct folders and imports new files with updated assignments', async () => {
    const source = path.join(runtime.temp, 'watched');
    const other = path.join(runtime.temp, 'disabled');
    await Promise.all([mkdir(path.join(source, 'nested'), { recursive: true }), mkdir(other)]);
    await configure(source);
    await configure(other);
    const [first, second] = (await snapshot()).folders;
    await action({ type: 'set-folder-enabled', id: second!.id, enabled: false });
    await action({ type: 'enable', enabled: false });
    await Promise.all([
      makeImage(path.join(source, 'first.PNG')),
      makeImage(path.join(source, 'nested', 'nested.png')),
      makeImage(path.join(other, 'other.png')),
      writeFile(path.join(source, 'ignored.txt'), 'unsupported'),
      writeFile(path.join(source, 'empty.png'), '')
    ]);
    await rescanAutoImportFolder();
    expect(await snapshot()).toMatchObject({ enabled: false, folders: [{ pending: 0 }, { pending: 0, enabled: false }] });
    await action({ type: 'enable', enabled: true });
    await vi.waitFor(async () => expect((await snapshot()).folders.map((folder) => folder.pending)).toEqual([1, 0]), { timeout: 6000 });
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
    await action({ type: 'save-folder', folder: { ...first!, tagIds: [], collectionIds: [], sourceAction: 'keep' } });
    await makeImage(path.join(source, 'next.jpg.png'));
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    await confirmPending();
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 6000 });
    const db = openLibraryDb(runtime.root);
    expect(db.prepare('SELECT tag_id FROM card_tags').all()).toEqual([{ tag_id: 'tag-1' }]);
    expect(db.prepare('SELECT collection_id FROM card_collections').all()).toEqual([{ collection_id: 'collection-1' }]);
    await action({ type: 'set-folder-enabled', id: second!.id, enabled: true });
    await vi.waitFor(async () => expect((await snapshot()).folders[1]?.pending).toBe(1), { timeout: 6000 });
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(3), { timeout: 6000 });
  }, 25_000);

  it('applies keep, ask and trash separately and never removes folders', async () => {
    const sources = ['keep', 'ask', 'trash'].map((name) => path.join(runtime.temp, name));
    const [keep, ask, trash] = sources;
    runtime.trash.mockImplementation(async (file) => { await rm(file); });
    for (const [index, source] of sources.entries()) {
      await mkdir(source);
      await makeImage(path.join(source, 'file.png'));
      await configure(source, (['keep', 'ask', 'trash'] as const)[index]!);
    }
    await vi.waitFor(async () => expect((await snapshot()).folders.map((folder) => folder.pending)).toEqual([1, 1, 1]), { timeout: 6000 });
    await confirmPending();
    await vi.waitFor(() => expect(cards()).toHaveLength(3), { timeout: 6000 });
    await vi.waitFor(async () => {
      expect((await snapshot()).sourceRequests).toHaveLength(1);
      expect(runtime.trash).toHaveBeenCalledWith(path.join(trash!, 'file.png'));
    });
    const request = (await snapshot()).sourceRequests[0]!;
    expect(request.path).toBe(ask);
    await action({ type: 'sources', ...request, action: 'keep' });
    expect((await snapshot()).sourceRequests).toHaveLength(0);
    await access(path.join(keep!, 'file.png'));
    await access(path.join(ask!, 'file.png'));
    await expect(access(path.join(trash!, 'file.png'))).rejects.toThrow();
    for (const source of sources) await access(source);
    expect(runtime.trash).toHaveBeenCalledTimes(1);
    const askFile = path.join(ask!, 'next.png');
    await makeImage(askFile);
    await vi.waitFor(async () => expect((await snapshot()).folders[1]?.pending).toBe(1), { timeout: 6000 });
    await confirmPending();
    await vi.waitFor(async () => expect((await snapshot()).sourceRequests).toHaveLength(1), { timeout: 6000 });
    await action({ type: 'sources', ...(await snapshot()).sourceRequests[0]!, action: 'trash' });
    await vi.waitFor(async () => expect(access(askFile)).rejects.toThrow());
    await access(ask!);
  }, 15_000);

  it('retries an unchanged file after an import failure and reports a trash failure without losing the source', async () => {
    const source = path.join(runtime.temp, 'retry');
    await mkdir(source);
    const file = path.join(source, 'one.png');
    await makeImage(file);
    await configure(source, 'trash');
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    runtime.failNextImport = true;
    await confirmPending();
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.failed).toBe(1), { timeout: 6000 });
    expect(cards()).toHaveLength(0);
    expect(runtime.trash).not.toHaveBeenCalled();
    const failure = (await errorPage({ activeOnly: true })).entries[0]!;
    expect(failure).toMatchObject({ kind: 'import', path: file, message: 'Временная ошибка чтения', resolvedAt: null });
    expect(failure.occurredAt).toBeTruthy();
    runtime.trash.mockRejectedValueOnce(Object.assign(new Error('Корзина недоступна'), { code: 'ENOENT' }));
    expect(await action({ type: 'retry-error', errorId: failure.id })).toEqual({ ok: true });
    await vi.waitFor(async () => expect((await snapshot()).folders[0]).toMatchObject({ failed: 0, imported: 1, sourceErrors: 1 }), { timeout: 6000 });
    expect(cards()).toHaveLength(1);
    await access(file);
    expect((await snapshot()).recentErrors[0]?.message).toBe('Корзина недоступна');
    const sourceFailure = (await errorPage({ activeOnly: true })).entries[0]!;
    expect(sourceFailure).toMatchObject({ kind: 'sources', path: file, message: 'Корзина недоступна' });
    expect((await errorPage()).entries).toHaveLength(2);
    runtime.trash.mockImplementation(async (original) => { await rm(original); });
    expect(await action({ type: 'retry-error', errorId: sourceFailure.id })).toEqual({ ok: true });
    await vi.waitFor(async () => {
      expect((await snapshot()).folders[0]?.sourceErrors).toBe(0);
      await expect(access(file)).rejects.toThrow();
    }, { timeout: 6000 });
    expect((await errorPage({ activeOnly: true })).entries).toHaveLength(0);
    expect(await action({ type: 'retry-error', errorId: sourceFailure.id })).toMatchObject({ ok: false });
    await expect(access(file)).rejects.toThrow();
    stopAutoImportWatcher();
    closeLibraryDb();
    await rescanAutoImportFolder();
    const history = (await errorPage()).entries;
    expect(history.map(({ kind }) => kind)).toEqual(['sources', 'import']);
    expect(history.every((entry) => !!entry.resolvedAt)).toBe(true);
  }, 15_000);

  it('keeps error history across pages and migrates an older job without inventing a date', async () => {
    const source = path.join(runtime.temp, 'journal');
    await mkdir(source);
    await configure(source);
    const folder = (await snapshot()).folders[0]!;
    const db = openLibraryDb(runtime.root);
    for (let index = 0; index < 105; index += 1) {
      const file = path.join(source, `${index}.png`);
      recordAutoImportError(db, { folderId: folder.id, folderPath: source, path: file,
        key: `test:${index}`, kind: 'scan-file', message: 'Ошибка чтения' });
      if (index % 2 === 0) resolveAutoImportError(db, folder.id, `test:${index}`);
    }
    db.prepare(`INSERT INTO auto_import_jobs (id, folder_id, folder_path, path, signature, bytes, state, assignment, error)
      VALUES (?, ?, ?, ?, '[]', 1, 'failed', '{}', 'Старая ошибка')`).run('legacy-job', folder.id, source, path.join(source, 'old.png'));
    stopAutoImportWatcher();
    closeLibraryDb();
    const first = await errorPage({ folderId: folder.id });
    expect(first.entries).toHaveLength(100);
    expect(first.entries[0]).toMatchObject({ message: 'Старая ошибка', occurredAt: null });
    const second = await errorPage({ folderId: folder.id, beforeId: first.nextBeforeId! });
    expect(second.entries).toHaveLength(6);
    expect(second.nextBeforeId).toBeNull();
    expect(new Set([...first.entries, ...second.entries].map(({ id }) => id)).size).toBe(106);
    expect((await errorPage({ folderId: folder.id, activeOnly: true })).entries).toHaveLength(53);
    expect((await errorPage({ folderId: 'other' })).entries).toHaveLength(0);
  });

  it('imports the current image and video formats through the same file queue', async () => {
    const source = path.join(runtime.temp, 'media-formats');
    await mkdir(source);
    const image = sharp({ create: { width: 48, height: 48, channels: 3, background: '#334499' } });
    await Promise.all([
      image.clone().jpeg().toFile(path.join(source, 'image.JPG')),
      image.clone().webp().toFile(path.join(source, 'image.webp')),
      image.clone().gif().toFile(path.join(source, 'animated.gif'))
    ]);
    await promisify(execFile)(resolveFfmpegExecutable(), [
      '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=48x48:d=1:r=2',
      '-pix_fmt', 'yuv420p', path.join(source, 'clip.mp4')
    ], { windowsHide: true, timeout: 15_000 });
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(4), { timeout: 6000 });
    await confirmPending();
    await vi.waitFor(() => expect(cards()).toHaveLength(4), { timeout: 20_000 });
    await vi.waitFor(async () => expect((await snapshot()).running).toBe(false), { timeout: 5000 });
    const rows = openLibraryDb(runtime.root).prepare('SELECT format, type FROM cards ORDER BY format').all();
    expect(rows).toEqual([
      { format: 'gif', type: 'video' }, { format: 'jpg', type: 'image' },
      { format: 'mp4', type: 'video' }, { format: 'webp', type: 'image' }
    ]);
  }, 35_000);

  it('isolates corrupt files and deleted assignments, then retries a repaired source', async () => {
    const bad = path.join(runtime.temp, 'bad');
    const good = path.join(runtime.temp, 'good');
    await Promise.all([mkdir(bad), mkdir(good)]);
    const badFile = path.join(bad, 'bad.png');
    await writeFile(badFile, 'broken content');
    await makeImage(path.join(good, 'good.png'));
    await configure(bad, 'trash');
    await configure(good);
    await vi.waitFor(async () => expect((await snapshot()).folders.map((folder) => folder.pending)).toEqual([1, 1]), { timeout: 6000 });
    const badFolder = (await snapshot()).folders[0]!;
    await action({ type: 'save-folder', folder: { ...badFolder, tagIds: ['missing'] } });
    expect((await snapshot()).folders[0]?.invalidAssignment).toBe(true);
    await confirmPending();
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
    await action({ type: 'save-folder', folder: { ...badFolder, tagIds: [] } });
    await confirmPending();
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.failed).toBe(1), { timeout: 6000 });
    expect(runtime.trash).not.toHaveBeenCalled();
    expect(await readFile(badFile, 'utf8')).toBe('broken content');
    await makeImage(badFile);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]).toMatchObject({ failed: 0, pending: 1 }), { timeout: 6000 });
    await confirmPending();
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 6000 });
    await vi.waitFor(() => expect(runtime.trash).toHaveBeenCalledWith(badFile));
  }, 25_000);

  it('checks free space before confirmation and resumes a queue interrupted by disk pressure', async () => {
    const source = path.join(runtime.temp, 'disk');
    await mkdir(source);
    await makeImage(path.join(source, 'one.png'));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    runtime.failDiskCheck = 1;
    expect(await confirmPending()).toMatchObject({ ok: false, error: 'Недостаточно места на диске' });
    expect((await snapshot()).folders[0]).toMatchObject({ pending: 1, queued: 0 });
    expect((await errorPage({ activeOnly: true })).entries[0]).toMatchObject({ kind: 'space', jobId: null });
    runtime.failDiskCheck = 3;
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({ waitingForSpace: true, progress: { current: 0, total: 1 } }));
    expect((await errorPage({ activeOnly: true })).entries[0]).toMatchObject({ kind: 'space' });
    expect(cards()).toHaveLength(0);
    expect(await action({ type: 'resume' })).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
    expect((await snapshot()).progress).toBeNull();
    expect((await errorPage({ activeOnly: true })).entries).toHaveLength(0);
  }, 15_000);

  it('keeps waiting work separate from other folders and preserves confirmed assignments until resolved', async () => {
    const later = path.join(runtime.temp, 'later');
    const other = path.join(runtime.temp, 'other');
    await Promise.all([mkdir(later), mkdir(other)]);
    await makeImage(path.join(later, 'waiting.png'));
    await configure(later);
    await configure(other, 'ask');
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    const waiting = (await snapshot()).folders[0]!;
    await action({ type: 'pause' });
    await confirmPending();
    await action({ type: 'set-folder-enabled', id: waiting.id, enabled: false });
    await action({ type: 'resume' });
    await makeImage(path.join(other, 'other.png'));
    await vi.waitFor(async () => expect((await snapshot()).folders[1]?.pending).toBe(1), { timeout: 6000 });
    expect(await confirmPending()).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
    expect((await snapshot()).progress).toEqual({ current: 1, total: 2 });
    expect((await snapshot()).sourceRequests[0]?.path).toBe(other);
    const request = (await snapshot()).sourceRequests[0]!;
    await action({ type: 'sources', ...request, action: 'keep' });
    runtime.visibleTags = [];
    await action({ type: 'set-folder-enabled', id: waiting.id, enabled: true });
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.blocked).toBe(1), { timeout: 6000 });
    expect(cards()).toHaveLength(1);
    const settings = (await snapshot()).folders[0]!;
    expect(await action({ type: 'resolve-assignments', ids: [waiting.id], useCurrentSettings: true })).toMatchObject({ ok: false });
    await action({ type: 'save-folder', folder: { ...settings, tagIds: [] } });
    expect(await action({ type: 'resolve-assignments', ids: [waiting.id], useCurrentSettings: true })).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(2), { timeout: 6000 });
    expect((await snapshot()).folders[0]).toMatchObject({ blocked: 0, imported: 1 });
    expect(openLibraryDb(runtime.root).prepare('SELECT tag_id FROM card_tags').all()).toEqual([{ tag_id: 'tag-1' }]);
  }, 25_000);

  it('does not run two workers against the same card after switching away and back mid-import', async () => {
    const root = runtime.root;
    const otherRoot = path.join(runtime.temp, 'other-library');
    const source = path.join(runtime.temp, 'source');
    await Promise.all([mkdir(otherRoot), mkdir(source)]);
    await makeImage(path.join(source, 'one.png'));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    let release!: () => void;
    runtime.importGate = new Promise<void>((resolve) => { release = resolve; });
    try {
      expect(await confirmPending()).toEqual({ ok: true });
      await vi.waitFor(() => expect(runtime.importCalls).toBe(1));
      runtime.root = otherRoot;
      runtime.id = 'library-2';
      expect((await snapshot()).folders).toHaveLength(0);
      runtime.root = root;
      runtime.id = 'library-1';
      await rescanAutoImportFolder();
      expect(runtime.importCalls).toBe(1);
      expect((await snapshot()).folders[0]?.queued).toBe(1);
    } finally {
      runtime.importGate = null;
      release();
    }
    await vi.waitFor(() => expect(cards()).toHaveLength(1), { timeout: 6000 });
    expect(runtime.importCalls).toBe(2);
    expect((await snapshot()).folders[0]).toMatchObject({ imported: 1, failed: 0, queued: 0 });
  }, 15_000);

  it('does not trash a source twice when its library is reopened during cleanup', async () => {
    const root = runtime.root;
    const otherRoot = path.join(runtime.temp, 'other-library');
    const source = path.join(runtime.temp, 'source');
    await Promise.all([mkdir(otherRoot), mkdir(source)]);
    const file = path.join(source, 'one.png');
    await makeImage(file);
    await configure(source, 'trash');
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    runtime.trash.mockImplementation(async (original) => {
      await gate;
      await rm(original);
    });
    try {
      await confirmPending();
      await vi.waitFor(() => expect(runtime.trash).toHaveBeenCalledTimes(1), { timeout: 6000 });
      runtime.root = otherRoot;
      runtime.id = 'library-2';
      expect((await snapshot()).folders).toHaveLength(0);
      runtime.root = root;
      runtime.id = 'library-1';
      await rescanAutoImportFolder();
      expect(runtime.trash).toHaveBeenCalledTimes(1);
    } finally { release(); }
    await vi.waitFor(() => {
      const state = openLibraryDb(runtime.root).prepare('SELECT source_state FROM auto_import_jobs WHERE state = ?')
        .get('imported') as { source_state: string };
      expect(state.source_state).toBe('done');
    }, { timeout: 6000 });
    expect(runtime.trash).toHaveBeenCalledTimes(1);
    expect((await snapshot()).folders[0]?.sourceErrors).toBe(0);
    await expect(access(file)).rejects.toThrow();
    await access(source);
  }, 15_000);

  it('pauses and cancels an active import after the current file, leaving every original untouched', async () => {
    const source = path.join(runtime.temp, 'active');
    await mkdir(source);
    for (const name of ['one.png', 'two.png', 'three.png']) await makeImage(path.join(source, name));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(3), { timeout: 6000 });
    let release!: () => void;
    runtime.importGate = new Promise<void>((resolve) => { release = resolve; });
    try {
      await confirmPending();
      await vi.waitFor(() => expect(runtime.importCalls).toBe(1));
      expect(await action({ type: 'enable', enabled: false })).toEqual({ ok: true });
    } finally {
      runtime.importGate = null;
      release();
    }
    await vi.waitFor(async () => {
      expect(cards()).toHaveLength(1);
      expect(await snapshot()).toMatchObject({ enabled: false, running: false, progress: { current: 1, total: 3 } });
    }, { timeout: 6000 });
    runtime.importGate = new Promise<void>((resolve) => { release = resolve; });
    try {
      expect(await action({ type: 'enable', enabled: true })).toEqual({ ok: true });
      await vi.waitFor(() => expect(runtime.importCalls).toBe(2));
      expect(await action({ type: 'cancel' })).toEqual({ ok: true });
    } finally {
      runtime.importGate = null;
      release();
    }
    await vi.waitFor(async () => {
      expect(cards()).toHaveLength(2);
      expect((await snapshot()).progress).toBeNull();
    }, { timeout: 6000 });
    expect(runtime.importCalls).toBe(2);
    await rescanAutoImportFolder();
    expect((await snapshot()).folders[0]?.pending).toBe(0);
    for (const name of ['one.png', 'two.png', 'three.png']) await access(path.join(source, name));
    expect(runtime.trash).not.toHaveBeenCalled();
  }, 20_000);

  it('pauses the running queue without disabling scanning, survives restart, resumes and clears pause on cancellation', async () => {
    const source = path.join(runtime.temp, 'pause-progress');
    await mkdir(source);
    for (const name of ['one.png', 'two.png', 'three.png']) await makeImage(path.join(source, name));
    await configure(source);
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(3), { timeout: 6000 });
    let release!: () => void;
    runtime.importGate = new Promise<void>((resolve) => { release = resolve; });
    try {
      await confirmPending();
      await vi.waitFor(() => expect(runtime.importCalls).toBe(1));
      expect(await action({ type: 'pause' })).toEqual({ ok: true });
      expect(await snapshot()).toMatchObject({ enabled: true, paused: true, running: true });
    } finally { runtime.importGate = null; release(); }
    await vi.waitFor(async () => expect(await snapshot()).toMatchObject({
      enabled: true, paused: true, running: false, progress: { current: 1, total: 3 }
    }), { timeout: 6000 });
    await makeImage(path.join(source, 'four.png'));
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    stopAutoImportWatcher();
    closeLibraryDb();
    await rescanAutoImportFolder();
    expect((await snapshot()).paused).toBe(true);
    expect(await action({ type: 'resume' })).toEqual({ ok: true });
    await vi.waitFor(() => expect(cards()).toHaveLength(3), { timeout: 6000 });
    expect((await snapshot()).paused).toBe(false);
    await action({ type: 'pause' });
    await confirmPending();
    expect(await action({ type: 'cancel' })).toEqual({ ok: true });
    expect(await snapshot()).toMatchObject({ paused: false, progress: null });
  }, 20_000);

  it('supports 400 independent watched folders, path replacement and removal', async () => {
    const db = openLibraryDb(runtime.root);
    await snapshot();
    const folders = Array.from({ length: 400 }, (_, index) => ({
      id: 'folder-' + index, name: 'Folder ' + index, path: path.join(runtime.temp, 'source-' + index),
      enabled: index < 398, sourceAction: 'keep' as const, tagIds: [], collectionIds: []
    }));
    for (let offset = 0; offset < folders.length; offset += 40) {
      await Promise.all(folders.slice(offset, offset + 40).map((folder) => mkdir(folder.path)));
    }
    await Promise.all([makeImage(path.join(folders[0]!.path, 'one.png')), makeImage(path.join(folders[399]!.path, 'disabled.png'))]);
    db.transaction(() => { for (const folder of folders) saveAutoImportFolder(db, folder); })();
    await action({ type: 'enable', enabled: true });
    await rescanAutoImportFolder();
    await vi.waitFor(async () => expect((await snapshot()).folders[0]?.pending).toBe(1), { timeout: 6000 });
    let result = await snapshot();
    expect(result.folders).toHaveLength(400);
    expect(result.folders[399]?.pending).toBe(0);
    expect(await action({ type: 'save-folder', folder: { ...folders[0]!, id: undefined } })).toMatchObject({ ok: false });
    expect(await action({ type: 'save-folder', folder: { ...folders[0]!, id: undefined, path: runtime.root } })).toMatchObject({ ok: false });
    const replacement = path.join(runtime.temp, 'replacement');
    await mkdir(replacement);
    expect(await action({ type: 'save-folder', folder: { ...folders[0]!, path: replacement } })).toEqual({ ok: true });
    await rescanAutoImportFolder();
    expect((await snapshot()).folders[0]).toMatchObject({ path: replacement, pending: 0 });
    expect(await action({ type: 'remove-folder', id: folders[0]!.id })).toEqual({ ok: true });
    result = await snapshot();
    expect(result.folders).toHaveLength(399);
    await access(path.join(folders[0]!.path, 'one.png'));
    await access(replacement);
  }, 30_000);
});
