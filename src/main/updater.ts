import { safeErrorSummary } from './privateLog';
import { hasWindowsPublisher } from './updatePublisher';
import { arcIpc } from './arcIpc';
import { app, BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';
import { CancellationToken } from 'builder-util-runtime';
import { readFile, writeFile, mkdir } from 'fs/promises';
import path from 'path';

import { getReleaseNotesForVersion, listReleaseNotes } from './releaseNotes';
import { arcGitlabReleaseFeedOptions } from './updateFeedGitlab';
import { recordDiagnosticEvent } from './feedback/diagnosticJournal';

const DISMISSED_FILENAME = 'update-dismissed-version.json';
const LAST_SEEN_FILENAME = 'last-seen-release-version.json';
const ARC_SITE_RELEASE_FEED = 'https://arcapp.ru/releases/';

type DismissedPayload = { version: string };
type LastSeenPayload = { version: string };

function dismissedPath(): string {
  return path.join(app.getPath('userData'), DISMISSED_FILENAME);
}

function lastSeenPath(): string {
  return path.join(app.getPath('userData'), LAST_SEEN_FILENAME);
}

function mainWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}

function sendToRenderer(channel: string, payload: unknown): void {
  const win = mainWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

async function readDismissedVersion(): Promise<string | null> {
  try {
    const raw = await readFile(dismissedPath(), 'utf8');
    const j = JSON.parse(raw) as DismissedPayload;
    return typeof j.version === 'string' ? j.version : null;
  } catch {
    return null;
  }
}

async function writeDismissedVersion(version: string): Promise<void> {
  await mkdir(path.dirname(dismissedPath()), { recursive: true });
  await writeFile(dismissedPath(), JSON.stringify({ version } satisfies DismissedPayload, null, 2), 'utf8');
}

async function readLastSeenVersion(): Promise<string | null> {
  try {
    const raw = await readFile(lastSeenPath(), 'utf8');
    const j = JSON.parse(raw) as LastSeenPayload;
    return typeof j.version === 'string' ? j.version : null;
  } catch {
    return null;
  }
}

async function writeLastSeenVersion(version: string): Promise<void> {
  await mkdir(path.dirname(lastSeenPath()), { recursive: true });
  await writeFile(lastSeenPath(), JSON.stringify({ version } satisfies LastSeenPayload, null, 2), 'utf8');
}

function validRelease(info: { version: string; files?: { url: string; sha512: string }[] }): boolean {
  if (process.platform !== 'win32') return true;
  if (!/^\d+\.\d+\.\d+$/.test(info.version)) return false;
  const current = app.getVersion().split('.').map(Number);
  const next = info.version.split('.').map(Number);
  const first = next.findIndex((v, i) => v !== current[i]);
  if (first < 0 || !(next[first] > current[first])) return false;
  if ('packages' in info && info.packages != null) return false;
  if (!Array.isArray(info.files) || info.files.length !== 1) return false;
  const file = info.files[0];
  if (!file || typeof file.url !== 'string' || typeof file.sha512 !== 'string' ||
      !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) return false;
  try {
    const url = new URL(file.url, ARC_SITE_RELEASE_FEED);
    return url.origin === new URL(ARC_SITE_RELEASE_FEED).origin && !url.username && !url.password &&
      !url.search && !url.hash && /^\/releases\/[A-Za-z0-9 ._-]+\.exe$/i.test(decodeURIComponent(url.pathname));
  } catch {
    return false;
  }
}

let approvedVersion: string | null = null;
let pendingInstall = false;
let updateDownloaded = false;
let downloadToken: CancellationToken | null = null;
/** Once GitHub check fails, stay on GitLab for this process (download uses same feed). */
let usingGitlabFallback = false;

function switchToGitlabFeed(): void {
  console.log('[updater] fallback to gitlab');
  autoUpdater.setFeedURL(arcGitlabReleaseFeedOptions());
  usingGitlabFallback = true;
}

async function checkForUpdatesWithFallback(): Promise<Awaited<ReturnType<typeof autoUpdater.checkForUpdates>>> {
  // Windows updates must follow the version explicitly published on the site.
  if (downloadToken || pendingInstall) throw new Error('Update in progress');
  if (process.platform === 'win32') {
    const result = await autoUpdater.checkForUpdates();
    if (result?.isUpdateAvailable && !validRelease(result.updateInfo)) throw new Error('Invalid release metadata');
    return result;
  }
  try {
    return await autoUpdater.checkForUpdates();
  } catch (err) {
    if (usingGitlabFallback) throw err;
    console.error('[updater] primary feed failed, trying gitlab', safeErrorSummary(err));
    switchToGitlabFeed();
    return await autoUpdater.checkForUpdates();
  }
}

function isCancelledDownload(err: unknown): boolean {
  if (downloadToken?.cancelled) return true;
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  return name === 'CancellationError';
}

export function registerArcUpdaterIpc(): void {
  arcIpc.handle('arc:get-app-version', () => app.getVersion());

  arcIpc.handle('arc:get-release-notes', async (_e, version: unknown) => {
    const v = typeof version === 'string' && version.trim() ? version.trim() : app.getVersion();
    return getReleaseNotesForVersion(v);
  });

  arcIpc.handle('arc:list-release-notes', async () => {
    const versions = await listReleaseNotes();
    return { versions };
  });

  arcIpc.handle('arc:get-last-seen-release-version', async () => readLastSeenVersion());

  arcIpc.handle('arc:set-last-seen-release-version', async (_e, version: unknown) => {
    if (typeof version !== 'string' || !version.trim()) return { ok: false as const };
    await writeLastSeenVersion(version.trim());
    return { ok: true as const };
  });

  arcIpc.handle('arc:dismiss-update-version', async (_e, version: unknown) => {
    if (typeof version !== 'string' || !version.trim()) return { ok: false as const };
    await writeDismissedVersion(version.trim());
    return { ok: true as const };
  });

  arcIpc.handle('arc:check-for-updates', async () => {
    if (!app.isPackaged) return { ok: false as const, reason: 'dev' as const };
    try {
      const result = await checkForUpdatesWithFallback();
      return { ok: true as const, updateInfo: result?.updateInfo ?? null };
    } catch (err) {
      console.error('[updater] checkForUpdates failed', safeErrorSummary(err));
      recordDiagnosticEvent(app.getPath('userData'), 'update_check_failed', 'error');
      return { ok: false as const, reason: 'error' as const };
    }
  });

  arcIpc.handle('arc:download-update', async () => {
    if (!app.isPackaged) return { ok: false as const };
    if (!approvedVersion || downloadToken || pendingInstall) return { ok: false as const };
    if (process.platform === 'win32' && !hasWindowsPublisher(process.resourcesPath)) {
      sendToRenderer('arc:update-error', { message: 'Не задан издатель обновления ARC' });
      return { ok: false as const };
    }
    updateDownloaded = false;
    pendingInstall = false;
    const token = new CancellationToken();
    downloadToken = token;
    try {
      await autoUpdater.downloadUpdate(token);
      if (token.cancelled) return { ok: false as const, cancelled: true as const };
      if (!updateDownloaded) return { ok: false as const };
      return { ok: true as const };
    } catch (err) {
      updateDownloaded = false;
      if (isCancelledDownload(err)) {
        sendToRenderer('arc:update-download-cancelled', {});
        return { ok: false as const, cancelled: true as const };
      }
      console.error('[updater] downloadUpdate failed', safeErrorSummary(err));
      recordDiagnosticEvent(app.getPath('userData'), 'update_download_failed', 'error');
      return { ok: false as const };
    } finally {
      if (downloadToken === token) downloadToken = null;
    }
  });

  arcIpc.handle('arc:cancel-update-download', () => {
    if (!app.isPackaged) return { ok: false as const };
    if (downloadToken) {
      downloadToken.cancel();
      updateDownloaded = false;
    }
    return { ok: true as const };
  });

  arcIpc.handle('arc:quit-and-install', () => {
    if (!app.isPackaged) return { ok: false as const };
    if (!updateDownloaded || pendingInstall) return { ok: false as const };
    pendingInstall = true;
    try {
      autoUpdater.quitAndInstall(false, true);
    } catch {
      pendingInstall = false;
      return { ok: false as const };
    }
    return { ok: true as const };
  });
}

export function initArcUpdater(): void {
  if (!app.isPackaged) return;

  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  if (process.platform === 'win32') {
    autoUpdater.setFeedURL({ provider: 'generic', url: ARC_SITE_RELEASE_FEED });
    // The website publishes the verified installer, not differential blockmaps.
    autoUpdater.disableDifferentialDownload = true;
  }

  autoUpdater.on('update-available', (info) => {
    if (downloadToken || pendingInstall) return;
    if (!validRelease(info)) {
      approvedVersion = null;
      updateDownloaded = false;
      sendToRenderer('arc:update-error', { message: 'Invalid release metadata' });
      return;
    }
    if (updateDownloaded && approvedVersion === info.version) return;
    approvedVersion = info.version;
    updateDownloaded = false;
    pendingInstall = false;
    void (async () => {
      const dismissed = await readDismissedVersion();
      if (approvedVersion !== info.version || dismissed === info.version) return;
      sendToRenderer('arc:update-available', {
        version: info.version,
        releaseDate: info.releaseDate ?? null
      });
    })();
  });

  autoUpdater.on('update-not-available', () => {
    if (downloadToken || pendingInstall) return;
    approvedVersion = null;
    updateDownloaded = false;
    sendToRenderer('arc:update-not-available', {});
  });

  autoUpdater.on('download-progress', (progress) => {
    sendToRenderer('arc:update-download-progress', {
      percent: progress.percent,
      transferred: progress.transferred,
      total: progress.total
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    if (!downloadToken || downloadToken.cancelled || !approvedVersion || info.version !== approvedVersion) return;
    updateDownloaded = true;
    sendToRenderer('arc:update-downloaded', {});
  });

  autoUpdater.on('error', (err) => {
    if (isCancelledDownload(err)) {
      sendToRenderer('arc:update-download-cancelled', {});
      return;
    }
    pendingInstall = false;
    console.error('[updater]', safeErrorSummary(err));
    sendToRenderer('arc:update-error', { message: String(err?.message ?? err) });
  });

  const delayMs = 4000;
  setTimeout(() => {
    void checkForUpdatesWithFallback().catch((err) => {
      console.error('[updater] startup check failed', safeErrorSummary(err));
    });
  }, delayMs);
}
