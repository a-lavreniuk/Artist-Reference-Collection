import { describe, it, expect, vi, afterEach } from 'vitest';
import path from 'path';
import { pathToFileURL } from 'url';
import { app, ipcMain, type WebContents } from 'electron';
import { arcIpc, registerArcWindow } from '../arcIpc';

vi.mock('electron', () => ({
  app: { isPackaged: true },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}));

function sender(page: Parameters<typeof registerArcWindow>[1]) {
  const url = pathToFileURL(path.resolve(__dirname, '../../renderer/dist', page)).href + '?cards=42#view';
  const frame = { url };
  const contents = { session: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() }, getURL: () => frame.url, on: vi.fn(), isDestroyed: () => false, mainFrame: frame } as unknown as WebContents;
  registerArcWindow(contents, page);
  return { sender: contents, senderFrame: frame };
}

function invoke(channel: string) {
  arcIpc.handle(channel, (_event, value) => value);
  return vi.mocked(ipcMain.handle).mock.calls.at(-1)![1] as (event: unknown, value?: number) => unknown;
}

afterEach(() => {
  vi.unstubAllEnvs();
  Object.assign(app, { isPackaged: true });
});

describe('ARC window permissions', () => {
  it('only accepts the registered main frame and matching document', () => {
    const run = invoke('arc:download-update');
    const event = sender('index.html');
    expect(run(event, 7)).toBe(7);
    expect(() => run({ ...event, senderFrame: { ...event.senderFrame } })).toThrow();
    expect(() => run({ ...event, senderFrame: null })).toThrow();
    expect(() => run({ ...event, sender: { ...event.sender } })).toThrow();
    event.senderFrame.url = 'http://localhost:5173/';
    expect(() => run(event)).toThrow();
    Object.assign(app, { isPackaged: false });
    vi.stubEnv('NODE_ENV', 'development');
    expect(run(event, 9)).toBe(9);
    event.senderFrame.url = 'http://localhost:5174/';
    expect(() => run(event)).toThrow();
  });

  it('allows text copying only in the main window and denies device access', () => {
    const { sender: main } = sender('index.html');
    const check = vi.mocked(main.session.setPermissionCheckHandler).mock.calls[0][0]!;
    const allowed = check as (contents: WebContents, permission: string) => boolean;
    expect(allowed(main, 'clipboard-sanitized-write')).toBe(true);
    expect(allowed(sender('card-viewer.html').sender, 'clipboard-sanitized-write')).toBe(false);
    expect(allowed(main, 'media')).toBe(false);
    expect(allowed(main, 'geolocation')).toBe(false);
    expect(allowed(main, 'clipboard-read')).toBe(false);
  });

  it('isolates viewer and splash capabilities', () => {
    const viewer = sender('card-viewer.html');
    expect(invoke('arc:storage-get-card')(viewer, 42)).toBe(42);
    expect(() => invoke('arc:download-update')(viewer)).toThrow();
    const event = sender('loading-screen.html');
    expect(invoke('loading:splash-ready')(event, 1)).toBe(1);
    const listener = vi.fn();
    const dispose = arcIpc.on('arc:get-media-server-origin', listener);
    const guarded = vi.mocked(ipcMain.on).mock.calls.at(-1)![1];
    guarded(event as unknown as Electron.IpcMainEvent);
    expect(event).toHaveProperty('returnValue', null);
    expect(listener).not.toHaveBeenCalled();
    dispose();
    expect(ipcMain.removeListener).toHaveBeenCalledWith('arc:get-media-server-origin', guarded);
  });
});
