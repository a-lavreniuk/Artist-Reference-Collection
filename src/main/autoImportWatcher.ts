import { safeErrorSummary } from './privateLog';
import { arcIpc } from './arcIpc';
import { randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { BrowserWindow, shell } from 'electron';
import { readAppPreferencesSync, resolveAutoImportForLibraryId } from './appPreferences';
import { isVideoExt } from './ffmpeg';
import { appendHistory } from './libraryHistory';
import { readLibraryRootSync } from './libraryRootConfig';
import { getActiveLibraryEntry, readLibraryRootConfigSync } from './librarySessionSnapshot';
import { isMaintenanceLocked } from './maintenanceLock';
import type { AutoImportAction, AutoImportAssignment, AutoImportCommand, AutoImportErrorKind, AutoImportErrorQuery, AutoImportFolder, AutoImportSnapshot } from './shared/autoImport';
import {
  autoImportAssignment, autoImportSettings, autoImportToken, beginAutoImportBatch, getAutoImportProgress, forgetAutoImportLocation,
  initAutoImportStore, listAutoImportFolders, observedAutoImportFiles, reconcileAutoImportFiles,
  recordAutoImportError, resolveAutoImportError, resolveScanFileErrors, getAutoImportError, getAutoImportErrorPage,
  saveAutoImportFolder, type AutoImportFile, type AutoImportJob
} from './storage/autoImportStore';
import { openLibraryDb } from './storage/db';
import { assertEnoughDiskSpace, volumeFreeBytes } from './storage/diskSpace';
import { importMediaFile } from './storage/libraryStorage';
import { filterVisibleTagIds } from './storage/tagCatalog';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);
const STABLE_MS = 2_000;
const RETRY_POLL_MS = 8_000;
const AUDIT_MS = 60_000;

type FolderWatch = {
  available: boolean | null;
  watcher?: FSWatcher;
  timer?: ReturnType<typeof setTimeout>;
  scan?: Promise<void>;
  rescanRequested?: boolean;
  scannedAt: number;
  identity?: string;
};
type Session = {
  root: string;
  libraryId: string;
  watches: Map<string, FolderWatch>;
  activeJobId?: string;
  cancelledActiveJobId?: string;
  worker?: Promise<void>;
  workerRequested?: boolean;
  cleanup: boolean;
  waitingForSpace: boolean;
};

let session: Session | undefined;
let polling: ReturnType<typeof setInterval> | undefined;
let notifyTimer: ReturnType<typeof setTimeout> | undefined;
let registered = false;
const deferredReviews = new Map<string, Map<string, symbol>>();
const workersByRoot = new Map<string, Promise<void>>();
const cleanupsByRoot = new Map<string, Promise<void>>();

function notifyChanged(cardsChanged = false): void {
  if (cardsChanged) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('arc:auto-import-cards-changed');
    }
  }
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = undefined;
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('arc:auto-import-changed');
    }
  }, 125);
}

function activeContext() {
  const root = readLibraryRootSync();
  const libraryId = getActiveLibraryEntry(readLibraryRootConfigSync())?.id;
  return root && libraryId ? { root, libraryId } : null;
}

function isCurrent(current: Session): boolean {
  const active = activeContext();
  return session === current && active?.root === current.root && active.libraryId === current.libraryId;
}

function sessionDb(current: Session): Database.Database {
  if (!isCurrent(current) || isMaintenanceLocked()) throw new Error('Автоимпорт сейчас недоступен');
  const db = openLibraryDb(current.root);
  initAutoImportStore(db, resolveAutoImportForLibraryId(readAppPreferencesSync(), current.libraryId));
  return db;
}

function getSession(): Session | undefined {
  const active = activeContext();
  if (session?.libraryId !== active?.libraryId || session?.root !== active?.root) {
    stopAutoImportWatcher();
    if (active) {
      session = { ...active, watches: new Map(), cleanup: false, waitingForSpace: false };
      polling = setInterval(() => background(() => refreshWatchers(session)), RETRY_POLL_MS);
      polling.unref();
    }
  }
  return session;
}

function background(operation: () => void | Promise<void>): void {
  void Promise.resolve().then(operation).catch((error: unknown) => {
    console.error('Auto-import:', safeErrorSummary(error));
  });
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function logFolderError(db: Database.Database, folder: Pick<AutoImportFolder, 'id' | 'path'>, kind: AutoImportErrorKind, message: string, filePath = folder.path): void {
  recordAutoImportError(db, { folderId: folder.id, folderPath: folder.path, path: filePath,
    key: kind === 'scan-file' ? `scan-file:${filePath}` : kind, kind, message });
}

function logJobError(db: Database.Database, job: AutoImportJob, kind: AutoImportErrorKind, message: string): void {
  recordAutoImportError(db, { folderId: job.folder_id, folderPath: job.folder_path, path: job.path,
    key: kind === 'sources' ? `source:${job.id}` : `job:${job.id}`, kind, message, jobId: job.id });
}

function closeWatch(entry: FolderWatch): void {
  entry.watcher?.close();
  if (entry.timer) clearTimeout(entry.timer);
}

export function stopAutoImportWatcher(): void {
  if (polling) clearInterval(polling);
  polling = undefined;
  for (const entry of session?.watches.values() ?? []) closeWatch(entry);
  session = undefined;
}

function pathKey(filePath: string): string {
  const normalized = path.resolve(filePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(pathKey(parent), pathKey(child));
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

async function folderIdentity(root: string, folderPath: string): Promise<string> {
  const [actualRoot, actualFolder, info] = await Promise.all([
    realpath(root), realpath(folderPath), stat(folderPath, { bigint: true })
  ]);
  const libraries = readLibraryRootConfigSync().libraries ?? [];
  const actualLibraries = await Promise.all(libraries.map(async (library) =>
    realpath(library.path).catch(() => library.path)));
  if (!info.isDirectory() || isWithin(actualRoot, actualFolder)
    || libraries.some((library) => isWithin(library.path, actualFolder) || isWithin(library.path, folderPath))
    || actualLibraries.some((libraryPath) => isWithin(libraryPath, actualFolder))) {
    throw new Error('Выберите другую папку. ARC уже использует этот путь для хранения файлов');
  }
  return JSON.stringify([pathKey(actualFolder), String(info.dev), String(info.ino), String(info.birthtimeNs)]);
}

async function readFileInstance(filePath: string, identity: string, stableOnly = false): Promise<AutoImportFile | null> {
  const info = await lstat(filePath, { bigint: true });
  if (!info.isFile()) return null;
  const now = Date.now();
  const modified = Number(info.mtimeMs);
  const lastChange = Math.max(Number(info.ctimeMs), modified <= now ? modified : 0);
  if (stableOnly && now - lastChange < STABLE_MS) return null;
  return {
    path: filePath,
    bytes: Number(info.size),
    signature: JSON.stringify([
      identity, String(info.dev), String(info.ino), String(info.birthtimeNs),
      String(info.size), String(info.mtimeNs), String(info.ctimeNs)
    ])
  };
}

async function assertSameFile(current: Session, job: AutoImportJob): Promise<void> {
  if (!isCurrent(current) || isMaintenanceLocked() || pathKey(path.dirname(job.path)) !== pathKey(job.folder_path)) {
    throw new Error('Источник автоимпорта больше недоступен');
  }
  const actual = await readFileInstance(job.path, await folderIdentity(current.root, job.folder_path));
  if (actual?.signature !== job.signature) throw new Error('Исходник изменился после подтверждения');
}

function scheduleScan(current: Session, id: string, entry: FolderWatch): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = undefined;
    background(() => refreshWatchers(current, new Set([id])));
  }, STABLE_MS);
}

async function scanFolder(
  current: Session,
  folder: AutoImportFolder & { legacy: boolean },
  entry: FolderWatch,
  retryCancelled: boolean
): Promise<void> {
  let identity: string;
  let files;
  try {
    identity = await folderIdentity(current.root, folder.path);
    files = await readdir(folder.path, { withFileTypes: true });
  } catch (reason) {
    entry.watcher?.close();
    entry.watcher = undefined;
    entry.available = false;
    if (isCurrent(current) && current.watches.get(folder.id) === entry && !isMaintenanceLocked()) {
      logFolderError(sessionDb(current), folder, 'scan-folder', messageOf(reason));
    }
    return;
  }
  if (!isCurrent(current) || current.watches.get(folder.id) !== entry || isMaintenanceLocked()) return;
  entry.available = true;
  if (entry.identity !== identity) {
    entry.watcher?.close();
    entry.watcher = undefined;
    entry.identity = identity;
  }
  if (!entry.watcher) {
    try {
      const watcher = watch(folder.path, () => scheduleScan(current, folder.id, entry));
      entry.watcher = watcher;
      watcher.on('error', (reason) => {
        watcher.close();
        if (entry.watcher === watcher) entry.watcher = undefined;
        background(() => {
          if (isCurrent(current) && current.watches.get(folder.id) === entry && !entry.watcher && !isMaintenanceLocked()) {
            logFolderError(sessionDb(current), folder, 'watch', messageOf(reason));
            notifyChanged();
          }
        });
      });
      resolveAutoImportError(sessionDb(current), folder.id, 'watch');
    } catch (reason) {
      // The periodic scan also covers folders without native watch support.
      logFolderError(sessionDb(current), folder, 'watch', messageOf(reason));
    }
  }

  const present = new Set<string>();
  const fileErrors = new Map<string, string>();
  const ready: Array<AutoImportFile & { alreadyImported?: boolean }> = [];
  const previous = folder.legacy
    ? new Map(observedAutoImportFiles(sessionDb(current), folder.id).map((job) => [job.path, job.signature]))
    : null;
  let settling = false;
  for (const file of files) {
    if (!file.isFile()) continue;
    const ext = path.extname(file.name).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext) && !isVideoExt(ext)) continue;
    const absolute = path.join(folder.path, file.name);
    present.add(absolute);
    const instance = await readFileInstance(absolute, identity, true).catch((reason: unknown) => {
      if ((reason as NodeJS.ErrnoException)?.code !== 'ENOENT') fileErrors.set(absolute, messageOf(reason));
      return undefined;
    });
    if (!isCurrent(current) || current.watches.get(folder.id) !== entry || isMaintenanceLocked()) return;
    if (instance === null) {
      settling = true;
      continue;
    }
    if (!instance?.bytes) continue;
    if (previous && previous.get(absolute) !== instance.signature) {
      const { isExactDuplicateIncomingFile } = await import('./duplicateScanService');
      if (!isCurrent(current) || isMaintenanceLocked()) return;
      ready.push({ ...instance, alreadyImported: await isExactDuplicateIncomingFile(current.root, absolute) });
    } else {
      ready.push(instance);
    }
  }
  const finalIdentity = await folderIdentity(current.root, folder.path).catch(() => null);
  if (!isCurrent(current) || current.watches.get(folder.id) !== entry || isMaintenanceLocked()) return;
  if (identity !== finalIdentity) {
    entry.available = false;
    entry.watcher?.close();
    entry.watcher = undefined;
    logFolderError(sessionDb(current), folder, 'scan-folder', 'Папка изменилась или стала недоступна во время сканирования');
    if (finalIdentity) scheduleScan(current, folder.id, entry);
    return;
  }
  const db = sessionDb(current);
  const latest = listAutoImportFolders(db).find(({ id }) => id === folder.id);
  if (!latest || !latest.enabled || latest.path !== folder.path || !autoImportSettings(db).enabled) return;
  resolveAutoImportError(db, folder.id, 'scan-folder');
  for (const [filePath, error] of fileErrors) logFolderError(db, folder, 'scan-file', error, filePath);
  resolveScanFileErrors(db, folder.id, new Set(fileErrors.keys()));
  reconcileAutoImportFiles(db, folder, present, ready);
  if (retryCancelled) {
    const available = new Map(ready.map((file) => [file.path, file.signature]));
    const unlock = db.prepare("UPDATE auto_import_jobs SET state = 'pending', assignment = NULL WHERE id = ?");
    db.transaction(() => {
      for (const job of observedAutoImportFiles(db, folder.id)) {
        if (job.state === 'cancelled' && available.get(job.path) === job.signature) unlock.run(job.id);
      }
    })();
  }
  if (folder.legacy && !settling) db.prepare('UPDATE auto_import_folders SET legacy = 0 WHERE id = ?').run(folder.id);
  entry.scannedAt = Date.now();
  if (settling) scheduleScan(current, folder.id, entry);
}

async function refreshWatchers(current: Session | undefined, scanIds?: ReadonlySet<string>, retryCancelled = false): Promise<void> {
  if (!current || !isCurrent(current) || isMaintenanceLocked()) return;
  const db = sessionDb(current);
  const activeFolders = autoImportSettings(db).enabled ? listAutoImportFolders(db).filter((folder) => folder.enabled) : [];
  const ids = new Set(activeFolders.map(({ id }) => id));
  for (const [id, entry] of current.watches) {
    if (ids.has(id)) continue;
    closeWatch(entry);
    current.watches.delete(id);
  }

  const tasks: Array<() => Promise<void>> = [];
  for (const folder of activeFolders) {
    const entry = current.watches.get(folder.id) ?? { available: null, scannedAt: 0 };
    current.watches.set(folder.id, entry);
    if (scanIds && !scanIds.has(folder.id)) continue;
    tasks.push(async () => {
      if (!scanIds && entry.watcher && Date.now() - entry.scannedAt < AUDIT_MS) {
        const identity = await folderIdentity(current.root, folder.path).catch(() => null);
        if (identity === entry.identity) return;
      }
      if (!isCurrent(current) || current.watches.get(folder.id) !== entry || isMaintenanceLocked()) return;
      if (entry.scan) {
        if (!retryCancelled) {
          if (scanIds) entry.rescanRequested = true;
          return entry.scan;
        }
        await entry.scan;
        if (!isCurrent(current) || current.watches.get(folder.id) !== entry || isMaintenanceLocked()) return;
      }
      entry.scan = scanFolder(current, folder, entry, retryCancelled).finally(() => {
        entry.scan = undefined;
        if (entry.rescanRequested && isCurrent(current) && current.watches.get(folder.id) === entry) {
          entry.rescanRequested = false;
          scheduleScan(current, folder.id, entry);
        }
        notifyChanged();
      });
      return entry.scan;
    });
  }
  notifyChanged();
  for (let offset = 0; offset < tasks.length; offset += 8) {
    await Promise.all(tasks.slice(offset, offset + 8).map((task) => task()));
  }
  startWorker(current);
}

/** An explicit rescan reopens only the reviews that were deferred when it started. */
async function rescanForReview(current: Session, ids: string[], retryCancelled = false): Promise<void> {
  const deferred = deferredReviews.get(current.libraryId);
  const prior = ids.map((id) => [id, deferred?.get(id)] as const);
  await refreshWatchers(current, new Set(ids), retryCancelled);
  if (!isCurrent(current) || !deferred) return;
  for (const [id, marker] of prior) {
    if (marker && deferred.get(id) === marker) deferred.delete(id);
  }
  if (!deferred.size && deferredReviews.get(current.libraryId) === deferred) deferredReviews.delete(current.libraryId);
  notifyChanged();
}

function validAssignment(db: Database.Database, current: Session, assignment: AutoImportAssignment): AutoImportAssignment {
  const tagIds = filterVisibleTagIds(assignment.tagIds, current.libraryId);
  const collectionExists = db.prepare('SELECT 1 FROM collections WHERE id = ?');
  return { ...assignment, tagIds, collectionIds: assignment.collectionIds.filter((id) => collectionExists.get(id)) };
}

function assignmentChanged(before: AutoImportAssignment, after: AutoImportAssignment): boolean {
  return before.tagIds.length !== after.tagIds.length || before.collectionIds.length !== after.collectionIds.length;
}

async function processSources(current: Session, jobs: AutoImportJob[]): Promise<void> {
  for (const job of jobs) {
    if (!isCurrent(current) || isMaintenanceLocked()) return;
    let error: string | null = null;
    try {
      await assertSameFile(current, job);
      const signature = JSON.parse(job.signature) as string[];
      if (signature[1] === '0' || signature[2] === '0') throw new Error('Не удалось подтвердить экземпляр файла');
      if (!isCurrent(current) || isMaintenanceLocked()) return;
      await shell.trashItem(job.path);
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason);
      if ((reason as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const [expectedIdentity] = JSON.parse(job.signature) as string[];
        const [actualIdentity, missing] = await Promise.all([
          folderIdentity(current.root, job.folder_path).catch(() => null),
          lstat(job.path).then(() => false, (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT')
        ]);
        // The original may already have been removed while a previous session was closing.
        if (actualIdentity === expectedIdentity && missing) error = null;
      }
    }
    if (!isCurrent(current) || isMaintenanceLocked()) return;
    const db = sessionDb(current);
    db.transaction(() => {
      db.prepare('UPDATE auto_import_jobs SET source_state = ?, error = ? WHERE id = ?')
        .run(error ? 'error' : 'done', error, job.id);
      if (error) logJobError(db, job, 'sources', error);
      else resolveAutoImportError(db, job.folder_id, `source:${job.id}`);
    })();
    notifyChanged();
  }
}

async function runWorker(current: Session): Promise<void> {
  const imported: string[] = [];
  try {
    while (isCurrent(current) && !isMaintenanceLocked()) {
      const db = sessionDb(current);
      const settings = autoImportSettings(db);
      if (!settings.enabled || settings.paused || current.waitingForSpace) return;
      const available = new Set(listAutoImportFolders(db)
        .filter((folder) => folder.enabled && current.watches.get(folder.id)?.available)
        .map(({ id }) => id));
      if (!available.size) return;
      const slots = [...available].map(() => '?').join(',');
      const job = db.prepare(`SELECT * FROM auto_import_jobs WHERE state = 'queued'
        AND folder_id IN (${slots}) ORDER BY rowid LIMIT 1`).get(...available) as AutoImportJob | undefined;
      if (!job) return;
      current.activeJobId = job.id;
      const assignment = JSON.parse(job.assignment!) as AutoImportAssignment;
      if (assignmentChanged(assignment, validAssignment(db, current, assignment))) {
        const message = 'Метка или коллекция стала недоступна';
        db.transaction(() => {
          db.prepare("UPDATE auto_import_jobs SET state = 'blocked', error = ? WHERE id = ?").run(message, job.id);
          logJobError(db, job, 'assignment', message);
        })();
        continue;
      }

      try {
        await assertEnoughDiskSpace(current.root, job.bytes);
      } catch (reason) {
        if (isCurrent(current) && !isMaintenanceLocked()) logJobError(sessionDb(current), job, 'space', messageOf(reason));
        current.waitingForSpace = true;
        return;
      }
      if (!isCurrent(current) || isMaintenanceLocked()) return;
      resolveAutoImportError(sessionDb(current), job.folder_id, `job:${job.id}`);

      try {
        await assertSameFile(current, job);
      } catch (reason) {
        // A missing volume keeps its queued items. A replacement must be confirmed again.
        const identity = await folderIdentity(current.root, job.folder_path).catch(() => null);
        if (!isCurrent(current) || isMaintenanceLocked()) return;
        const entry = current.watches.get(job.folder_id);
        if (identity) {
          const liveDb = sessionDb(current);
          liveDb.transaction(() => {
            liveDb.prepare("UPDATE auto_import_jobs SET state = 'obsolete' WHERE id = ?").run(job.id);
            logJobError(liveDb, job, 'changed', messageOf(reason));
          })();
          if (entry) scheduleScan(current, job.folder_id, entry);
        } else if (entry) {
          closeWatch(entry);
          entry.watcher = undefined;
          entry.available = false;
          logFolderError(sessionDb(current), { id: job.folder_id, path: job.folder_path }, 'scan-folder', messageOf(reason));
        }
        continue;
      }

      if (!isCurrent(current) || isMaintenanceLocked()) return;
      const result = await importMediaFile(current.root, job.path, {
        autoImport: {
          cardId: job.id,
          tagIds: assignment.tagIds,
          collectionIds: assignment.collectionIds,
          validateSource: () => assertSameFile(current, job),
          markImported: (transactionDb) => {
            if (!isCurrent(current) || isMaintenanceLocked()) throw new Error('Импорт приостановлен');
            if (assignmentChanged(assignment, validAssignment(transactionDb, current, assignment))) {
              throw new Error('Метка или коллекция стала недоступна');
            }
            const result = transactionDb.prepare(`UPDATE auto_import_jobs SET state = 'imported',
              source_state = ?, error = NULL WHERE id = ? AND state = 'queued'`).run(assignment.sourceAction, job.id);
            if (!result.changes) throw new Error('Подтверждённый файл изменился');
            resolveAutoImportError(transactionDb, job.folder_id, `job:${job.id}`);
          }
        }
      }).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }));
      if (!isCurrent(current) || isMaintenanceLocked()) return;
      const liveDb = sessionDb(current);
      if (result.ok) {
        imported.push(result.row.id);
        if (assignment.sourceAction === 'trash') startCleanup(current);
        if (imported.length >= 16) await reportImported(current, imported.splice(0));
      } else {
        if (/ENOSPC|недостаточно места/i.test(result.error)) {
          logJobError(liveDb, job, 'space', result.error);
          current.waitingForSpace = true;
          return;
        }
        const state = assignmentChanged(assignment, validAssignment(liveDb, current, assignment)) ? 'blocked' : 'failed';
        liveDb.transaction(() => {
          const updated = liveDb.prepare("UPDATE auto_import_jobs SET state = ?, error = ? WHERE id = ? AND state = 'queued'")
            .run(state, result.error, job.id);
          if (updated.changes) logJobError(liveDb, job, state === 'blocked' ? 'assignment' : 'import', result.error);
        })();
      }
      notifyChanged();
    }
  } finally {
    if (isCurrent(current) && !isMaintenanceLocked()) {
      const db = sessionDb(current);
      if (current.cancelledActiveJobId) {
        db.prepare("UPDATE auto_import_jobs SET state = 'cancelled' WHERE id = ? AND state = 'queued'")
          .run(current.cancelledActiveJobId);
        current.cancelledActiveJobId = undefined;
      }
      if (!db.prepare("SELECT 1 FROM auto_import_jobs WHERE state = 'queued' LIMIT 1").get()) {
        db.prepare('UPDATE auto_import_settings SET paused = 0 WHERE singleton = 1').run();
        current.waitingForSpace = false;
      }
    }
    current.activeJobId = undefined;
    if (isCurrent(current) && imported.length) await reportImported(current, imported);
    notifyChanged();
  }
}

async function reportImported(current: Session, ids: string[]): Promise<void> {
  const [{ queueCardsForIndexing }, { triggerDuplicateScanAfterImport }] = await Promise.all([
    import('./ipcAi'), import('./ipcDuplicates')
  ]);
  if (!isCurrent(current)) return;
  notifyChanged(true);
  background(() => appendHistory(current.root, `Автоимпорт: добавлено ${ids.length}`));
  background(() => queueCardsForIndexing(ids));
  background(() => triggerDuplicateScanAfterImport());
}

function startCleanup(current: Session): void {
  if (current.cleanup || !isCurrent(current) || isMaintenanceLocked()) return;
  current.cleanup = true;
  const root = pathKey(current.root);
  const previous = cleanupsByRoot.get(root);
  if (previous) {
    void previous.finally(() => {
      current.cleanup = false;
      if (isCurrent(current)) startCleanup(current);
    });
    return;
  }
  const cleanup = (async () => {
    try {
      while (isCurrent(current) && !isMaintenanceLocked()) {
        const jobs = sessionDb(current).prepare("SELECT * FROM auto_import_jobs WHERE source_state = 'trash' LIMIT 16")
          .all() as AutoImportJob[];
        if (!jobs.length) break;
        await processSources(current, jobs);
      }
    } catch (error) {
      console.error('Auto-import cleanup:', safeErrorSummary(error));
    } finally {
      current.cleanup = false;
      notifyChanged();
    }
  })().finally(() => {
    if (cleanupsByRoot.get(root) === cleanup) cleanupsByRoot.delete(root);
  });
  cleanupsByRoot.set(root, cleanup);
}

function startWorker(current: Session): void {
  if (!isCurrent(current) || isMaintenanceLocked()) return;
  // Confirmation can race the previous batch's asynchronous report.
  if (current.worker) {
    current.workerRequested = true;
    return;
  }
  current.workerRequested = false;
  const db = sessionDb(current);
  startCleanup(current);
  if (!db.prepare("SELECT 1 FROM auto_import_jobs WHERE state = 'queued' LIMIT 1").get()) return;
  if (autoImportSettings(db).paused || !autoImportSettings(db).enabled || current.waitingForSpace) return;
  const root = pathKey(current.root);
  const previous = workersByRoot.get(root);
  if (previous) {
    // A previous session may still be unwinding a copy to the same card directory.
    current.worker = previous.finally(() => {
      current.worker = undefined;
      if (isCurrent(current)) startWorker(current);
    });
    return;
  }
  const worker = runWorker(current).catch((error: unknown) => console.error('Auto-import worker:', safeErrorSummary(error)))
    .finally(() => {
      if (workersByRoot.get(root) === worker) workersByRoot.delete(root);
      current.worker = undefined;
      notifyChanged();
      if (current.workerRequested && isCurrent(current)) startWorker(current);
    });
  workersByRoot.set(root, worker);
  current.worker = worker;
}

export function restartAutoImportWatcher(): void {
  background(() => refreshWatchers(getSession()));
}

export function resumeAutoImportIfNeeded(): void {
  restartAutoImportWatcher();
}

export async function rescanAutoImportFolder(): Promise<void> {
  const current = getSession();
  if (!current || isMaintenanceLocked()) return;
  const ids = listAutoImportFolders(sessionDb(current)).map(({ id }) => id);
  await refreshWatchers(current, new Set(ids));
}

function jobsByFolder(db: Database.Database, condition: "state = 'pending'" | "source_state = 'ask'"): Map<string, AutoImportJob[]> {
  const groups = new Map<string, AutoImportJob[]>();
  const jobs = db.prepare('SELECT * FROM auto_import_jobs WHERE ' + condition).all() as AutoImportJob[];
  for (const job of jobs) {
    const key = condition === "source_state = 'ask'" ? JSON.stringify([job.folder_id, job.folder_path]) : job.folder_id;
    const group = groups.get(key);
    if (group) group.push(job);
    else groups.set(key, [job]);
  }
  return groups;
}

export async function getAutoImportSnapshot(expectedRoot?: string): Promise<AutoImportSnapshot | null> {
  const current = getSession();
  if (!current || isMaintenanceLocked()) return null;
  if (expectedRoot && pathKey(current.root) !== pathKey(expectedRoot)) return null;
  const freeBytes = await volumeFreeBytes(current.root);
  if (!isCurrent(current) || isMaintenanceLocked()) return null;
  const db = sessionDb(current);
  const settings = autoImportSettings(db);
  const pending = jobsByFolder(db, "state = 'pending'");
  const asks = jobsByFolder(db, "source_state = 'ask'");
  const counts = new Map<string, Map<string, number>>();
  const groups = db.prepare(`SELECT folder_id, state, COUNT(*) AS count FROM auto_import_jobs
    WHERE state IN ('queued', 'imported', 'failed', 'blocked') GROUP BY folder_id, state`).all() as
    Array<{ folder_id: string; state: string; count: number }>;
  for (const { folder_id, state, count } of groups) {
    const folderCounts = counts.get(folder_id) ?? new Map<string, number>();
    folderCounts.set(state, count);
    counts.set(folder_id, folderCounts);
  }
  const sourceErrors = new Map((db.prepare(`SELECT folder_id, COUNT(*) AS count FROM auto_import_jobs
    WHERE source_state = 'error' GROUP BY folder_id`).all() as Array<{ folder_id: string; count: number }>)
    .map(({ folder_id, count }) => [folder_id, count]));
  const activeAssignmentIssues = new Set((db.prepare("SELECT folder_id FROM auto_import_errors WHERE error_key = 'assignment' AND resolved_at IS NULL")
    .all() as Array<{ folder_id: string }>).map(({ folder_id }) => folder_id));
  const folders = listAutoImportFolders(db).map(({ legacy: _legacy, ...folder }) => {
    const assignment = folder.enabled ? validAssignment(db, current, folder) : folder;
    const invalidAssignment = folder.enabled && assignmentChanged(folder, assignment);
    if (invalidAssignment) {
      const missingTags = folder.tagIds.filter((id) => !assignment.tagIds.includes(id));
      const missingCollections = folder.collectionIds.filter((id) => !assignment.collectionIds.includes(id));
      const detail = [
        missingTags.length ? `Недоступные метки: ${missingTags.join(', ')}` : '',
        missingCollections.length ? `Недоступные коллекции: ${missingCollections.join(', ')}` : ''
      ].filter(Boolean).join('. ');
      logFolderError(db, folder, 'assignment', detail);
    } else if (activeAssignmentIssues.has(folder.id)) {
      resolveAutoImportError(db, folder.id, 'assignment');
    }
    return { folder, invalidAssignment };
  });
  const errorCounts = new Map((db.prepare(`SELECT folder_id, COUNT(*) AS total,
    SUM(CASE WHEN resolved_at IS NULL THEN 1 ELSE 0 END) AS active,
    SUM(CASE WHEN resolved_at IS NULL AND kind IN ('scan-file', 'watch', 'changed') THEN 1 ELSE 0 END) AS scan_errors
    FROM auto_import_errors GROUP BY folder_id`).all() as Array<{ folder_id: string; total: number; active: number; scan_errors: number }>)
    .map((row) => [row.folder_id, row]));
  return {
    libraryId: current.libraryId,
    enabled: !!settings.enabled,
    paused: !!settings.paused,
    scanning: [...current.watches.values()].some((entry) => !!entry.scan),
    running: !!current.activeJobId,
    waitingForSpace: current.waitingForSpace,
    progress: getAutoImportProgress(db),
    freeBytes,
    errorCount: [...errorCounts.values()].reduce((sum, item) => sum + item.total, 0),
    activeErrorCount: [...errorCounts.values()].reduce((sum, item) => sum + item.active, 0),
    folders: folders.map(({ folder, invalidAssignment }) => {
      const jobs = pending.get(folder.id) ?? [];
      const totals = counts.get(folder.id);
      return {
        ...folder,
        available: current.watches.get(folder.id)?.available ?? null,
        pending: jobs.length,
        pendingBytes: jobs.reduce((sum, job) => sum + job.bytes, 0),
        pendingToken: autoImportToken(jobs),
        pendingNames: jobs.slice(0, 4).map((job) => path.basename(job.path)),
        queued: totals?.get('queued') ?? 0,
        imported: totals?.get('imported') ?? 0,
        failed: totals?.get('failed') ?? 0,
        blocked: totals?.get('blocked') ?? 0,
        sourceErrors: sourceErrors.get(folder.id) ?? 0,
        invalidAssignment,
        reviewDeferred: deferredReviews.get(current.libraryId)?.has(folder.id) ?? false,
        errorCount: errorCounts.get(folder.id)?.total ?? 0,
        activeErrorCount: errorCounts.get(folder.id)?.active ?? 0,
        scanErrors: errorCounts.get(folder.id)?.scan_errors ?? 0
      };
    }),
    sourceRequests: [...asks.values()].flatMap((jobs) => {
      const { folder_id: folderId, folder_path: path } = jobs[0]!;
      return counts.get(folderId)?.get('queued') ? [] : [{ folderId, path, count: jobs.length, token: autoImportToken(jobs) }];
    }),
    recentErrors: (db.prepare(`SELECT path, error AS message FROM auto_import_jobs
      WHERE error IS NOT NULL AND (state IN ('failed', 'blocked') OR source_state = 'error')
      ORDER BY rowid DESC LIMIT 20`).all() as AutoImportSnapshot['recentErrors'])
  };
}

function sanitizeIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id))] : [];
}

function checkedSourceAction(value: unknown): AutoImportFolder['sourceAction'] {
  if (value === 'ask' || value === 'keep' || value === 'trash') return value;
  throw new Error('Неизвестное действие с исходниками');
}

async function changeSettings(current: Session, action: AutoImportAction): Promise<AutoImportFolder | undefined> {
  const db = sessionDb(current);
  const folders = listAutoImportFolders(db);
  switch (action.type) {
    case 'enable':
      db.prepare('UPDATE auto_import_settings SET enabled = ? WHERE singleton = 1').run(Number(action.enabled === true));
      break;
    case 'save-folder':
    case 'update-folder': {
      const requestedId = action.type === 'save-folder' ? action.folder.id : action.id;
      const existing = folders.find(({ id }) => id === requestedId);
      if ((action.type === 'update-folder' || requestedId) && !existing) throw new Error('Папка не найдена');
      const input = action.type === 'save-folder' ? action.folder : { ...existing!, ...action.changes };
      if (typeof input.path !== 'string' || !path.isAbsolute(input.path)) throw new Error('Укажите папку');
      const folderPath = path.resolve(input.path);
      if (folders.some((folder) => folder.id !== existing?.id && pathKey(folder.path) === pathKey(folderPath))) {
        throw new Error('Эта папка уже добавлена');
      }
      if (existing?.path !== folderPath) {
        await folderIdentity(current.root, folderPath);
        if (!isCurrent(current)) throw new Error('Настройки изменились. Откройте их снова');
      }
      const liveDb = sessionDb(current);
      const { folder, locationChanged } = liveDb.transaction(() => {
        // Recheck after resolving the filesystem path, because another window may have saved meanwhile.
        const latest = listAutoImportFolders(liveDb);
        const latestExisting = latest.find(({ id }) => id === requestedId);
        if (requestedId && !latestExisting) throw new Error('Папка удалена');
        const values = action.type === 'save-folder' ? action.folder : { ...latestExisting!, ...action.changes };
        const folder: AutoImportFolder = {
          id: latestExisting?.id ?? randomUUID(),
          path: folderPath,
          name: typeof values.name === 'string' && values.name.trim()
            ? values.name.trim() : latestExisting?.name || path.basename(folderPath) || folderPath,
          enabled: values.enabled === true,
          tagIds: sanitizeIds(values.tagIds),
          collectionIds: sanitizeIds(values.collectionIds),
          sourceAction: checkedSourceAction(values.sourceAction)
        };
        const locationChanged = latestExisting?.path !== folderPath;
        if (latest.some((item) => item.id !== folder.id && pathKey(item.path) === pathKey(folder.path))) {
          throw new Error('Эта папка уже добавлена');
        }
        if (latestExisting && locationChanged) {
          const busy = liveDb.prepare("SELECT 1 FROM auto_import_jobs WHERE folder_id = ? AND state = 'queued' LIMIT 1").get(folder.id);
          if (busy) throw new Error('Завершите или отмените добавление файлов перед сменой пути');
          forgetAutoImportLocation(liveDb, folder.id);
        }
        saveAutoImportFolder(liveDb, folder, latestExisting?.legacy && !locationChanged);
        if (!latestExisting && latest.length === 0) {
          liveDb.prepare('UPDATE auto_import_settings SET enabled = 1 WHERE singleton = 1').run();
        }
        return { folder, locationChanged };
      })();
      if (locationChanged) {
        const previous = current.watches.get(folder.id);
        if (previous) closeWatch(previous);
        current.watches.delete(folder.id);
      }
      return folder;
    }
    case 'set-folder-enabled': {
      const currentFolder = folders.find(({ id }) => id === action.id);
      if (!currentFolder) throw new Error('Папка не найдена');
      const { legacy, ...folder } = currentFolder;
      const updated = { ...folder, enabled: action.enabled === true };
      saveAutoImportFolder(db, updated, legacy);
      return updated;
    }
    case 'remove-folder':
      if (!folders.some(({ id }) => id === action.id)) throw new Error('Папка не найдена');
      db.transaction(() => {
        const busy = db.prepare("SELECT 1 FROM auto_import_jobs WHERE folder_id = ? AND state = 'queued' LIMIT 1").get(action.id);
        if (busy) throw new Error('Завершите или отмените добавление файлов перед удалением папки');
        forgetAutoImportLocation(db, action.id);
        db.prepare('DELETE FROM auto_import_folders WHERE id = ?').run(action.id);
      })();
      deferredReviews.get(current.libraryId)?.delete(action.id);
      break;
  }
}

async function confirmFiles(current: Session, requested: Array<{ id: string; token: string }>): Promise<void> {
  const selected = new Map(requested.map(({ id, token }) => [id, token]));
  if (!selected.size) throw new Error('Нет файлов для добавления');
  const collect = (db: Database.Database) => {
    if (!autoImportSettings(db).enabled) throw new Error('Автоимпорт выключен');
    const pending = jobsByFolder(db, "state = 'pending'");
    const result = listAutoImportFolders(db).filter((folder) => selected.has(folder.id)).map((folder) => {
      if (deferredReviews.get(current.libraryId)?.has(folder.id)) {
        throw new Error('Сначала повторно просканируйте папку');
      }
      const jobs = pending.get(folder.id) ?? [];
      const assignment = autoImportAssignment(folder);
      if (!folder.enabled || !current.watches.get(folder.id)?.available || !jobs.length || autoImportToken(jobs) !== selected.get(folder.id)) {
        throw new Error('Список файлов изменился. Проверьте его и подтвердите ещё раз');
      }
      if (assignmentChanged(assignment, validAssignment(db, current, assignment))) {
        throw new Error('Сначала обновите метки и коллекции в настройках папки');
      }
      return { folder, jobs };
    });
    if (result.length !== selected.size) throw new Error('Список папок изменился');
    return result;
  };
  const preliminary = collect(sessionDb(current));
  const bytes = preliminary.reduce((sum, group) => sum + group.jobs.reduce((size, job) => size + job.bytes, 0), 0);
  const queued = sessionDb(current).prepare("SELECT COALESCE(SUM(bytes), 0) AS bytes FROM auto_import_jobs WHERE state = 'queued'")
    .get() as { bytes: number };
  try {
    await assertEnoughDiskSpace(current.root, bytes + queued.bytes);
  } catch (reason) {
    if (isCurrent(current) && !isMaintenanceLocked()) {
      const db = sessionDb(current);
      for (const { folder } of preliminary) logFolderError(db, folder, 'space', messageOf(reason));
    }
    throw reason;
  }
  const db = sessionDb(current);
  db.transaction(() => {
    const confirmed = collect(db);
    const batch = beginAutoImportBatch(db);
    const queue = db.prepare("UPDATE auto_import_jobs SET state = 'queued', assignment = ?, batch_id = ? WHERE id = ? AND state = 'pending'");
    for (const { folder, jobs } of confirmed) {
      resolveAutoImportError(db, folder.id, 'space');
      const assignment = JSON.stringify(autoImportAssignment(folder));
      for (const job of jobs) queue.run(assignment, batch, job.id);
    }
  })();
}

async function handleAction(action: AutoImportAction, expectedRoot?: string): Promise<AutoImportFolder | undefined> {
  const current = getSession();
  if (!current || action?.libraryId !== current.libraryId ||
    (expectedRoot && pathKey(current.root) !== pathKey(expectedRoot))) {
    throw new Error('Настройки изменились. Откройте их снова');
  }
  const db = sessionDb(current);
  let updatedFolder: AutoImportFolder | undefined;
  switch (action.type) {
    case 'enable': {
      const wasEnabled = !!autoImportSettings(db).enabled;
      await changeSettings(current, action);
      if (action.enabled && !wasEnabled) {
        const ids = listAutoImportFolders(sessionDb(current)).map(({ id }) => id);
        background(() => rescanForReview(current, ids));
      } else {
        await refreshWatchers(current, new Set());
      }
      break;
    }
    case 'save-folder':
    case 'update-folder':
    case 'set-folder-enabled':
    case 'remove-folder': {
      const id = action.type === 'save-folder' ? action.folder.id : action.id;
      const before = listAutoImportFolders(db).find((folder) => folder.id === id);
      updatedFolder = await changeSettings(current, action);
      const rescan = updatedFolder?.enabled && (!before?.enabled || before.path !== updatedFolder.path);
      if (rescan && updatedFolder) {
        const ids = [updatedFolder.id];
        background(() => rescanForReview(current, ids));
      } else if (action.type === 'remove-folder' || updatedFolder?.enabled === false) {
        await refreshWatchers(current, new Set());
      } else {
        background(() => refreshWatchers(current));
      }
      break;
    }
    case 'open-folder': {
      const folder = listAutoImportFolders(db).find(({ id }) => id === action.id);
      if (!folder) throw new Error('Папка не найдена');
      try {
        if (!(await stat(folder.path)).isDirectory()) throw new Error('Not a directory');
      } catch {
        throw new Error('Папка недоступна');
      }
      if (!isCurrent(current)) throw new Error('Настройки изменились. Откройте их снова');
      const error = await shell.openPath(folder.path);
      if (error) throw new Error(error);
      return;
    }
    case 'scan': {
      const ids = sanitizeIds(action.ids);
      background(() => rescanForReview(current, ids, true));
      break;
    }
    case 'confirm':
      await confirmFiles(current, action.folders);
      break;
    case 'defer-review': {
      const folders = new Set(listAutoImportFolders(db).map(({ id }) => id));
      const ids = sanitizeIds(action.ids).filter((id) => folders.has(id));
      const deferred = deferredReviews.get(current.libraryId) ?? new Map<string, symbol>();
      for (const id of ids) deferred.set(id, Symbol());
      if (deferred.size) deferredReviews.set(current.libraryId, deferred);
      break;
    }
    case 'pause':
    case 'resume':
      if (action.type === 'resume') current.waitingForSpace = false;
      db.prepare('UPDATE auto_import_settings SET paused = ? WHERE singleton = 1').run(Number(action.type === 'pause'));
      break;
    case 'cancel':
      db.prepare(`UPDATE auto_import_jobs SET state = 'cancelled', error = NULL
        WHERE state = 'queued' AND id != ?`).run(current.activeJobId ?? '');
      current.cancelledActiveJobId = current.activeJobId;
      current.waitingForSpace = false;
      db.prepare('UPDATE auto_import_settings SET paused = 0 WHERE singleton = 1').run();
      db.prepare("UPDATE auto_import_errors SET resolved_at = ? WHERE kind = 'space' AND job_id IS NOT NULL AND resolved_at IS NULL")
        .run(new Date().toISOString());
      break;
    case 'retry':
    case 'resolve-assignments': {
      const ids = new Set(sanitizeIds(action.ids));
      const state = action.type === 'retry' ? 'failed' : 'blocked';
      const jobs = db.prepare('SELECT * FROM auto_import_jobs WHERE state = ?').all(state) as AutoImportJob[];
      const folders = new Map(listAutoImportFolders(db).map((folder) => [folder.id, folder]));
      const update = db.prepare("UPDATE auto_import_jobs SET state = 'queued', assignment = ?, batch_id = ?, error = NULL WHERE id = ?");
      db.transaction(() => {
        const batch = beginAutoImportBatch(db);
        for (const job of jobs) {
          if (!ids.has(job.folder_id)) continue;
          const previous = JSON.parse(job.assignment!) as AutoImportAssignment;
          const folder = folders.get(job.folder_id);
          const settings = action.type === 'resolve-assignments' && action.useCurrentSettings && folder
            ? { ...autoImportAssignment(folder), sourceAction: previous.sourceAction }
            : previous;
          const assignment = action.type === 'resolve-assignments' ? validAssignment(db, current, settings) : previous;
          if (action.type === 'resolve-assignments' && action.useCurrentSettings && assignmentChanged(settings, assignment)) {
            throw new Error('Сначала обновите метки и коллекции в настройках папки');
          }
          update.run(JSON.stringify(assignment), batch, job.id);
          resolveAutoImportError(db, job.folder_id, `job:${job.id}`);
        }
      })();
      break;
    }
    case 'retry-error': {
      const entry = getAutoImportError(db, action.errorId);
      if (!entry || entry.resolvedAt || !entry.jobId) throw new Error('Эта ошибка больше не требует повторной попытки');
      const job = db.prepare('SELECT * FROM auto_import_jobs WHERE id = ?').get(entry.jobId) as AutoImportJob | undefined;
      if (!job) throw new Error('Файл больше не находится в очереди автоимпорта');
      db.transaction(() => {
        if (entry.kind === 'sources' && job.source_state === 'error') {
          db.prepare("UPDATE auto_import_jobs SET source_state = 'trash', error = NULL WHERE id = ?").run(job.id);
          resolveAutoImportError(db, job.folder_id, `source:${job.id}`);
          return;
        }
        const folder = listAutoImportFolders(db).find(({ id }) => id === job.folder_id);
        if (!folder || !folder.enabled) throw new Error('Сначала включите папку автоимпорта');
        if (job.state !== 'failed' && job.state !== 'blocked') throw new Error('Файл уже обработан');
        const previous = JSON.parse(job.assignment!) as AutoImportAssignment;
        const assignment = job.state === 'blocked'
          ? { ...autoImportAssignment(folder), sourceAction: previous.sourceAction } : previous;
        if (assignmentChanged(assignment, validAssignment(db, current, assignment))) {
          throw new Error('Сначала обновите метки и коллекции в настройках папки');
        }
        const batch = beginAutoImportBatch(db);
        db.prepare("UPDATE auto_import_jobs SET state = 'queued', assignment = ?, batch_id = ?, error = NULL WHERE id = ?")
          .run(JSON.stringify(assignment), batch, job.id);
        resolveAutoImportError(db, job.folder_id, `job:${job.id}`);
      })();
      break;
    }
    case 'sources': {
      const jobs = jobsByFolder(db, "source_state = 'ask'").get(JSON.stringify([action.folderId, action.path])) ?? [];
      if (autoImportToken(jobs) !== action.token) throw new Error('Список исходников изменился');
      const next = action.action === 'trash' ? 'trash' : 'keep';
      db.transaction(() => {
        const apply = db.prepare('UPDATE auto_import_jobs SET source_state = ? WHERE id = ?');
        for (const job of jobs) apply.run(next, job.id);
      })();
      break;
    }
    default:
      throw new Error('Неизвестное действие автоимпорта');
  }
  startWorker(current);
  notifyChanged();
  return updatedFolder;
}

/** MCP uses the same validation, storage and watcher updates as the settings UI. */
export async function applyAutoImportCommandForRoot(root: string, command: AutoImportCommand): Promise<AutoImportFolder | undefined> {
  const current = getSession();
  if (!current || pathKey(current.root) !== pathKey(root)) throw new Error('Библиотека изменилась');
  if (command.type === 'save-folder' || command.type === 'update-folder') {
    const values = command.type === 'save-folder' ? command.folder : command.changes;
    const assignment: AutoImportAssignment = {
      tagIds: sanitizeIds(values.tagIds),
      collectionIds: sanitizeIds(values.collectionIds),
      sourceAction: 'ask'
    };
    if (assignmentChanged(assignment, validAssignment(sessionDb(current), current, assignment))) {
      throw new Error('Указаны недоступные метки или коллекции');
    }
  }
  return handleAction({ ...command, libraryId: current.libraryId }, root);
}

export function registerAutoImportIpc(): void {
  if (registered) return;
  registered = true;
  arcIpc.handle('arc:auto-import-rescan', async () => {
    const current = getSession();
    if (current && !isMaintenanceLocked()) {
      const ids = listAutoImportFolders(sessionDb(current)).map(({ id }) => id);
      await rescanForReview(current, ids, true);
    }
    return { ok: true as const };
  });
  arcIpc.handle('arc:auto-import-snapshot', () => getAutoImportSnapshot());
  arcIpc.handle('arc:auto-import-errors', (_event, query: AutoImportErrorQuery) => {
    const current = getSession();
    if (!current || query?.libraryId !== current.libraryId || isMaintenanceLocked()) {
      throw new Error('Автоимпорт сейчас недоступен');
    }
    if ((query.folderId !== undefined && typeof query.folderId !== 'string') ||
      (query.beforeId !== undefined && (!Number.isSafeInteger(query.beforeId) || query.beforeId <= 0))) {
      throw new Error('Неверные параметры журнала');
    }
    return getAutoImportErrorPage(sessionDb(current), query);
  });
  arcIpc.handle('arc:auto-import-action', async (_event, action: AutoImportAction) => {
    try {
      await handleAction(action);
      return { ok: true as const };
    } catch (error) {
      notifyChanged();
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
