import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  root: '/library',
  readIndex: vi.fn(),
  send: vi.fn()
}));

vi.mock('../arcIpc', async () => ({ arcIpc: (await import('electron')).ipcMain }));
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: state.send } }] },
  ipcMain: { handle: (name: string, handler: never) => state.handlers.set(name, handler) }
}));
vi.mock('../libraryRootConfig', () => ({ readLibraryRootSync: () => state.root }));
vi.mock('../appPreferences', () => ({ readAppPreferencesSync: () => ({ notifyDuplicatesFound: true }) }));
vi.mock('../multiLibrary', () => ({
  listLibrariesFromConfig: () => [{ id: 'real-id', active: true, path: state.root, name: 'Studio' }]
}));
vi.mock('../storage/db', () => ({
  withLibraryDbReadonly: (_root: string, read: Function) => read({ prepare: () => ({ all: state.readIndex }) })
}));
vi.mock('../storage/containerSkippedDuplicates', () => ({ resolveContainerPathForDuplicates: () => null }));
vi.mock('../storage/libraryStorage', () => ({
  ensureLibraryReady: vi.fn(),
  getSystemData: () => ({ duplicateSimilarityThresholdPct: 100 }),
  getLibraryDetailTemplateFromDb: () => ({}),
  listSkippedDuplicatePairs: () => [],
  listSkippedDuplicatePairsReadonly: () => [],
  listCategories: () => [],
  listAllTags: () => [],
  listCollections: () => [],
  getActiveCardsByIds: (_: string, ids: Set<string>) =>
    new Map([...ids].map((id) => [id, { id, originalRel: id + '.jpg', tagIds: [], fileSize: 10 }])),
  rowToCardRecord: (card: unknown) => card,
  addSkippedDuplicatePair: vi.fn()
}));

import { registerDuplicateIpc, triggerDuplicateScanAfterImport } from '../ipcDuplicates';

it('opens the notified matches with real library ids without starting another scan', async () => {
  const phashJson = JSON.stringify({ rotHashes: ['0'.repeat(64)], hist: [1] });
  state.readIndex.mockReturnValue(['one', 'two'].map((id, i) => ({
    id, cursor: i + 1, type: 'image', originalRel: id + '.jpg', fileSize: 10 + i, phashJson
  })));
  registerDuplicateIpc(async () => state.root, () => undefined);
  await triggerDuplicateScanAfterImport();
  expect(state.send).toHaveBeenCalledWith('arc:duplicates-found', {});
  const result = await state.handlers.get('arc:duplicate-scan-run')!({}, { fromAlert: true });
  expect(result.pairs).toMatchObject([{
    libraryIdA: 'real-id', libraryIdB: 'real-id', cardA: { id: 'one' }, cardB: { id: 'two' }
  }]);
  expect(state.readIndex).toHaveBeenCalledTimes(1);
});
