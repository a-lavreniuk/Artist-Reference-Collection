import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  events: new Map<string, (...args: any[]) => any>(),
  check: vi.fn(), download: vi.fn(), install: vi.fn(), feed: vi.fn()
}));
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => 'unused', getVersion: () => '1.0.0' },
  BrowserWindow: { getFocusedWindow: () => undefined, getAllWindows: () => [] },
  ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => mocks.handlers.set(name, handler) }
}));
vi.mock('electron-updater', () => ({ autoUpdater: {
  setFeedURL: mocks.feed, checkForUpdates: mocks.check, downloadUpdate: mocks.download,
  quitAndInstall: mocks.install, on: (name: string, handler: (...args: any[]) => any) => mocks.events.set(name, handler)
} }));
vi.mock('../feedback/diagnosticJournal', () => ({ recordDiagnosticEvent: vi.fn() }));
vi.mock('../releaseNotes', () => ({ getReleaseNotesForVersion: vi.fn(), listReleaseNotes: vi.fn() }));

describe('site update feed', () => {
  const platform = process.platform;
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers(); vi.clearAllMocks(); mocks.handlers.clear(); mocks.events.clear();
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  });
  afterEach(() => { vi.useRealTimers(); Object.defineProperty(process, 'platform', { value: platform, configurable: true }); });

  it('uses the site without falling back when it is unavailable', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    expect(mocks.feed).toHaveBeenCalledOnce();
    expect(mocks.feed).toHaveBeenCalledWith({ provider: 'generic', url: 'https://arcapp.ru/releases/' });
    mocks.check.mockRejectedValueOnce(new Error('offline'));
    expect(await mocks.handlers.get('arc:check-for-updates')!()).toEqual({ ok: false, reason: 'error' });
    expect(mocks.feed).toHaveBeenCalledOnce();
  });

  it('does not install after a failed download', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    mocks.download.mockRejectedValueOnce(new Error('checksum mismatch'));
    expect(await mocks.handlers.get('arc:download-update')!()).toEqual({ ok: false });
    expect(mocks.handlers.get('arc:quit-and-install')!()).toEqual({ ok: false });
    expect(mocks.install).not.toHaveBeenCalled();
  });
});
