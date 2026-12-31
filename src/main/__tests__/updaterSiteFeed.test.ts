import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  events: new Map<string, (...args: any[]) => any>(),
  publisher: vi.fn(() => true), check: vi.fn(), download: vi.fn(), install: vi.fn(), feed: vi.fn()
}));
vi.mock('../updatePublisher', () => ({ hasWindowsPublisher: mocks.publisher }));
vi.mock('../arcIpc', async () => ({ arcIpc: (await import('electron')).ipcMain }));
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

const release = {
  version: '1.0.1',
  files: [{ url: 'ARC-Setup-1.0.1.exe', sha512: Buffer.alloc(64).toString('base64') }]
};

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

  it('blocks downloads without a configured publisher', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    mocks.publisher.mockReturnValueOnce(false);
    mocks.events.get('update-available')!(release);
    expect(await mocks.handlers.get('arc:download-update')!()).toEqual({ ok: false });
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.handlers.get('arc:quit-and-install')!().ok).toBe(false);
  });

  it('does not install after a failed download', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    mocks.events.get('update-available')!(release);
    mocks.download.mockRejectedValueOnce(new Error('checksum mismatch'));
    expect(await mocks.handlers.get('arc:download-update')!()).toEqual({ ok: false });
    expect(mocks.handlers.get('arc:quit-and-install')!()).toEqual({ ok: false });
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it('only installs the approved completed download once', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    mocks.events.get('update-available')!(release);
    mocks.download.mockImplementationOnce(async () => mocks.events.get('update-downloaded')!(release));
    expect(await mocks.handlers.get('arc:download-update')!()).toEqual({ ok: true });
    const install = mocks.handlers.get('arc:quit-and-install')!;
    expect(install().ok).toBe(true);
    expect(install().ok).toBe(false);
    expect(mocks.install).toHaveBeenCalledOnce();
  });

  it('rejects invalid metadata and unsolicited completion', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    for (const info of [
      { ...release, version: '0.9.9' },
      { ...release, files: [{ ...release.files[0], url: 'https://example.org/setup.exe' }] },
      { ...release, files: [{ ...release.files[0], sha512: '' }] }
    ]) {
      mocks.events.get('update-available')!(info);
      expect((await mocks.handlers.get('arc:download-update')!()).ok).toBe(false);
    }
    expect(mocks.download).not.toHaveBeenCalled();
    mocks.events.get('update-downloaded')!(release);
    expect(mocks.handlers.get('arc:quit-and-install')!().ok).toBe(false);
  });

  it('ignores completion for a different version', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    mocks.events.get('update-available')!(release);
    mocks.download.mockImplementationOnce(async () => {
      mocks.events.get('update-downloaded')!({ ...release, version: '1.0.2' });
    });
    expect((await mocks.handlers.get('arc:download-update')!()).ok).toBe(false);
    expect(mocks.handlers.get('arc:quit-and-install')!().ok).toBe(false);
  });

  it('ignores completion after cancellation', async () => {
    const updater = await import('../updater');
    updater.initArcUpdater(); updater.registerArcUpdaterIpc();
    mocks.events.get('update-available')!(release);
    mocks.download.mockImplementationOnce(async () => {
      mocks.handlers.get('arc:cancel-update-download')!();
      mocks.events.get('update-downloaded')!(release);
    });
    expect((await mocks.handlers.get('arc:download-update')!()).cancelled).toBe(true);
    expect(mocks.handlers.get('arc:quit-and-install')!().ok).toBe(false);
  });
});
