import { app, ipcMain, type WebContents, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';

const channels = {
  'loading-screen.html': ['loading:splash-ready', 'loading:splash-fade-complete'],
  'screenshot-picker.html': ['arc:screenshot-picker-confirm', 'arc:screenshot-picker-cancel'],
  'screenshot-window-picker.html': [
    'arc:screenshot-window-picker-at-point', 'arc:screenshot-window-picker-confirm', 'arc:screenshot-window-picker-cancel'
  ],
  'color-eyedropper.html': [
    'arc:color-eyedropper-get-frame', 'arc:color-eyedropper-confirm', 'arc:color-eyedropper-cancel'
  ],
  'card-viewer.html': [
    'arc:storage-get-card', 'arc:to-file-url', 'arc:get-media-server-origin',
    'arc:card-viewer-set-always-on-top', 'arc:card-viewer-set-opacity', 'arc:card-viewer-close',
    'arc:card-viewer-resolve-path', 'arc:card-viewer-start-file-drag'
  ]
};

type Page = 'index.html' | keyof typeof channels;
const pages = new WeakMap<WebContents, Page>();

export function isArcDevelopment(): boolean {
  return !app.isPackaged && process.env.NODE_ENV === 'development';
}

function matchesPage(raw: string, page: Page): boolean {
  try {
    const url = new URL(raw);
    if (isArcDevelopment()) {
      return url.origin === 'http://localhost:5173' && url.protocol === 'http:' && !url.username && !url.password &&
        (url.pathname === '/' + page || (page === 'index.html' && url.pathname === '/'));
    }
    return url.protocol === 'file:' && !url.host &&
      path.relative(path.resolve(__dirname, '..', 'renderer', 'dist', page), fileURLToPath(url)) === '';
  } catch {
    return false;
  }
}

const configuredSessions = new WeakSet<Electron.Session>();

function allowPermission(contents: WebContents | null, permission: string): boolean {
  return permission === 'clipboard-sanitized-write' && !!contents && pages.get(contents) === 'index.html' &&
    !contents.isDestroyed() && matchesPage(contents.getURL(), 'index.html');
}

export function registerArcWindow(contents: WebContents, page: Page): void {
  pages.set(contents, page);
  const session = contents.session;
  if (!configuredSessions.has(session)) {
    session.setPermissionCheckHandler(allowPermission);
    session.setPermissionRequestHandler((sender, permission, respond) => respond(allowPermission(sender, permission)));
    configuredSessions.add(session);
  }
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('will-navigate', (event, url) => {
    if (!matchesPage(url, page)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!matchesPage(url, page)) event.preventDefault();
  });
}

function allowed(event: IpcMainEvent | IpcMainInvokeEvent, channel: string): boolean {
  const page = pages.get(event.sender);
  if (!page || event.sender.isDestroyed()) return false;
  const frame = event.senderFrame;
  return !!frame && frame === event.sender.mainFrame && matchesPage(frame.url, page) &&
    (page === 'index.html' || channels[page].includes(channel));
}

export const arcIpc = {
  handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (!allowed(event, channel)) throw new Error('IPC access denied');
      return listener(event, ...args);
    });
  },
  on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void): () => void {
    const guarded = (event: IpcMainEvent, ...args: unknown[]) => {
      if (allowed(event, channel)) listener(event, ...args);
      else if (['arc:set-active-media-tab', 'arc:get-media-server-origin', 'arc:storage-list-cards-sync'].includes(channel)) {
        event.returnValue = null;
      }
    };
    ipcMain.on(channel, guarded);
    return () => ipcMain.removeListener(channel, guarded);
  }
};
