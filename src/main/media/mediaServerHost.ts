import { app, utilityProcess, type UtilityProcess } from 'electron';
import path from 'path';
import {
  getActiveMediaTab,
  getMediaGeneration,
  setActiveMediaTab,
  type MediaSectionTab
} from '../mediaGate';

let child: UtilityProcess | null = null;
let mediaOrigin: string | null = null;
let startPromise: Promise<string> | null = null;
let lastLibraryRoot: string | null = null;
let mediaRestartAttempts = 0;
let mediaIntentionalShutdown = false;
let restartTimer: ReturnType<typeof setTimeout> | undefined;
let cancelStart: (() => void) | undefined;
const MAX_MEDIA_RESTARTS = 5;

function workerScriptPath(): string {
  return path.join(__dirname, 'mediaServerWorker.js');
}

function postToWorker(payload: unknown): void {
  if (child) {
    child.postMessage(payload);
  }
}

export function getArcMediaServerOrigin(): string | null {
  return mediaOrigin;
}

export function syncStagingTokenToMediaWorker(
  token: string,
  absPath: string,
  expiresAt: number
): void {
  postToWorker({ type: 'staging-register', token, absPath, expiresAt });
}

export function syncArcMediaServerLibraryRoot(libraryRoot: string | null): void {
  postToWorker({ type: 'library-root', libraryRoot });
}

export function syncArcMediaServerLibraryRoots(roots: Record<string, string>): void {
  postToWorker({ type: 'library-roots', roots });
}

export function syncArcMediaServerActiveTab(tab: MediaSectionTab | null): void {
  postToWorker({
    type: 'active-tab',
    tab,
    generation: getMediaGeneration()
  });
}

export function setActiveMediaTabAndSync(tab: MediaSectionTab | null): void {
  setActiveMediaTab(tab);
  syncArcMediaServerActiveTab(tab);
}

export async function startArcMediaServer(libraryRoot: string | null): Promise<string> {
  lastLibraryRoot = libraryRoot;
  if (mediaOrigin) return mediaOrigin;
  if (startPromise) return startPromise;

  clearTimeout(restartTimer);
  mediaIntentionalShutdown = false;
  startPromise = new Promise<string>((resolve, reject) => {
    const dev = !app.isPackaged && process.env.NODE_ENV === 'development';
    const proc = utilityProcess.fork(workerScriptPath(), dev ? ['--arc-dev-media'] : [], {
      serviceName: 'arc-media-server'
    });
    child = proc;
    const startedAt = Date.now();

    const timeout = setTimeout(() => {
      if (child !== proc) return;
      fail(new Error('arc-media-server start timeout'));
      proc.kill();
    }, 15000);
    const fail = (err: Error) => {
      clearTimeout(timeout);
      cancelStart = undefined;
      child = null;
      startPromise = null;
      reject(err);
    };

    cancelStart = () => fail(new Error('arc-media-server stopped'));
    proc.on('exit', (code) => {
      if (child !== proc) return;
      clearTimeout(timeout);
      const hadReadyOrigin = Boolean(mediaOrigin);
      if (!mediaOrigin) {
        fail(new Error(`arc-media-server exited before ready (${String(code)})`));
      }
      mediaOrigin = null;
      child = null;
      startPromise = null;
      if (mediaIntentionalShutdown || !hadReadyOrigin) return;
      if (Date.now() - startedAt >= 60_000) mediaRestartAttempts = 0;
      if (mediaRestartAttempts >= MAX_MEDIA_RESTARTS) return;
      mediaRestartAttempts += 1;
      restartTimer = setTimeout(() => {
        if (!mediaIntentionalShutdown && !child) {
          void startArcMediaServer(lastLibraryRoot).catch(() => console.error('Media server restart failed'));
        }
      }, 750);
    });

    proc.on('message', (message: { type?: string; origin?: string }) => {
      if (child === proc && message?.type === 'ready' && typeof message.origin === 'string') {
        clearTimeout(timeout);
        cancelStart = undefined;
        mediaOrigin = message.origin;
        resolve(message.origin);
      }
    });

    proc.on('spawn', () => {
      if (child !== proc) return;
      postToWorker({ type: 'init', libraryRoot });
      syncArcMediaServerActiveTab(getActiveMediaTab());
    });
  });

  return startPromise;
}

export function shutdownArcMediaServer(): void {
  mediaIntentionalShutdown = true;
  mediaRestartAttempts = 0;
  clearTimeout(restartTimer);
  const proc = child;
  cancelStart?.();
  child = null;
  proc?.kill();
  mediaOrigin = null;
  startPromise = null;
}
