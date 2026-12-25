import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import path from 'path';
import { stat } from 'fs/promises';

import {
  BACKGROUND_DUPLICATE_THRESHOLD_PCT,
  IMPORT_DUPLICATE_THRESHOLD_PCT,
  matchKindFromSimilarity,
  meetsImportThreshold,
  pairKey,
  scopedPairKey
} from './duplicateMatch';
import {
  createDuplicateMatcher,
  FALLBACK_SCAN_LIBRARY_ID,
  prepareFingerprint,
  visualScore,
  type DuplicatePairDto,
  type DuplicateScanIndexItem,
  type DuplicateScanLibrary
} from './duplicateScanPairs';
import { readAppPreferencesSync } from './appPreferences';
import { isVideoExt } from './ffmpeg';
import { readLibraryRootSync } from './libraryRootConfig';
import { openLibraryDb, withLibraryDbReadonly } from './storage/db';
import {
  getSystemData,
  listSkippedDuplicatePairs
} from './storage/libraryStorage';
import { computeImagePhash } from './storage/thumbnails';
import type { ImageDupFingerprint } from './storage/types';
import { waitForNavigationIpc } from './ipcNavigationPriority';

export type {
  DuplicatePairDto,
  DuplicateScanIndexItem,
  DuplicateScanLibrary,
  DuplicateScanScope
} from './duplicateScanPairs';
export { collectDuplicatePairsFromIndex, FALLBACK_SCAN_LIBRARY_ID } from './duplicateScanPairs';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);

export type ImportDuplicateMatchDto = {
  path: string;
  existingCardId: string;
  similarity: number;
  matchKind: 'exact' | 'similar';
};

export type DuplicateScanProgress = {
  scannedCards: number;
  totalCards: number;
  duplicatesFound: number;
};

export type DuplicateScanResult = {
  pairs: DuplicatePairDto[];
  scannedCards: number;
  totalCards: number;
  spaceSavedBytes: number;
  cancelled: boolean;
};

let sessionSkippedPairs = new Set<string>();
let cachedScanPairs: DuplicatePairDto[] = [];
let duplicatesNotifiedThisSession = false;
let scanInFlight = false;
let currentScan: AbortController | undefined;
let alertResult: { root: string; result: DuplicateScanResult } | undefined;

export function getAlertScanResult(root: string): DuplicateScanResult | undefined {
  return alertResult?.root === root ? alertResult.result : undefined;
}

export function resetDuplicateScanSession(): void {
  sessionSkippedPairs = new Set();
}

export function requestScanCancel(): void {
  currentScan?.abort();
}

export function addSessionSkippedPair(
  idA: string,
  idB: string,
  libraryIdA?: string,
  libraryIdB?: string
): void {
  if (libraryIdA && libraryIdB) {
    sessionSkippedPairs.add(scopedPairKey(libraryIdA, idA, libraryIdB, idB));
  }
  sessionSkippedPairs.add(pairKey(idA, idB));
}

export function getCachedDuplicatePairs(): DuplicatePairDto[] {
  return [...cachedScanPairs];
}

export async function sha256File(absPath: string, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const hash = createHash('sha256');
    const stream = createReadStream(absPath, { signal });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', () => resolve(null));
  });
}

function isImagePath(absPath: string): boolean {
  return IMAGE_EXT.has(path.extname(absPath).toLowerCase());
}

function isVideoMediaPath(absPath: string): boolean {
  return isVideoExt(path.extname(absPath));
}

async function findExactFile(libraryRoot: string, absolutePath: string, type: 'video' | 'image') {
  const size = await stat(absolutePath).then((info) => info.size, () => null);
  if (size === null) return null;
  const rows = openLibraryDb(libraryRoot).prepare(
    `SELECT id, original_rel AS originalRel FROM cards
     WHERE type = ? AND COALESCE(is_deleted, 0) = 0
       AND (file_size = ? OR file_size IS NULL OR file_size <= 0)`
  ).all(type, size) as Array<{ id: string; originalRel: string }>;
  if (!rows.length) return null;
  const incomingSha = await sha256File(absolutePath);
  if (!incomingSha) return null;
  for (const row of rows) {
    if (await sha256File(path.join(libraryRoot, row.originalRel)) === incomingSha) return row.id;
  }
  return null;
}

export async function findExactDuplicateVideoCard(
  libraryRoot: string,
  absolutePath: string
): Promise<string | null> {
  if (!isVideoMediaPath(absolutePath)) return null;
  return findExactFile(libraryRoot, absolutePath, 'video');
}

function buildLibraryImageIndex(libraryRoot: string) {
  const rows = openLibraryDb(libraryRoot).prepare(
    `SELECT id, original_rel AS originalRel, file_size AS fileSize, phash_json AS phashJson
     FROM cards WHERE type = 'image' AND COALESCE(is_deleted, 0) = 0`
  ).all() as Array<{ id: string; originalRel: string; fileSize: number | null; phashJson: string | null }>;
  return rows.map((row) => {
    const phash = parsePhashJson(row.phashJson);
    return {
      id: row.id,
      originalAbs: path.join(libraryRoot, row.originalRel),
      fileSize: row.fileSize,
      phash: phash ? prepareFingerprint(phash) : null
    };
  });
}

function isIndexPairSkipped(
  a: DuplicateScanIndexItem,
  b: DuplicateScanIndexItem,
  intraSkippedByLibrary: Map<string, Set<string>>,
  crossSkipped: Set<string>,
  session: Set<string>
): boolean {
  const scoped = scopedPairKey(a.libraryId, a.id, b.libraryId, b.id);
  if (crossSkipped.has(scoped) || session.has(scoped)) return true;
  if (a.libraryId === b.libraryId) {
    const intra = intraSkippedByLibrary.get(a.libraryId);
    if (intra?.has(pairKey(a.id, b.id))) return true;
    if (session.has(pairKey(a.id, b.id))) return true;
  }
  return false;
}

function parsePhashJson(raw: string | null): ImageDupFingerprint | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ImageDupFingerprint;
  } catch {
    return null;
  }
}

async function appendScanIndex(
  lib: DuplicateScanLibrary,
  index: DuplicateScanIndexItem[],
  signal: AbortSignal
): Promise<void> {
  let cursor = 0;
  while (!signal.aborted) {
    const rows = withLibraryDbReadonly(lib.path, (db) => db.prepare(
      `SELECT rowid AS cursor, id, type, original_rel AS originalRel,
              file_size AS fileSize, phash_json AS phashJson
       FROM cards WHERE rowid > ? AND type IN ('image','video') AND COALESCE(is_deleted, 0) = 0
       ORDER BY rowid LIMIT 500`
    ).all(cursor) as Array<{
      cursor: number;
      id: string;
      type: 'image' | 'video';
      originalRel: string;
      fileSize: number | null;
      phashJson: string | null;
    }>);
    if (!rows?.length) break;
    for (const row of rows) {
      cursor = row.cursor;
      index.push({
        libraryId: lib.id, libraryName: lib.name, libraryRoot: lib.path,
        id: row.id, type: row.type,
        originalAbs: path.join(lib.path, row.originalRel.replace(/\//g, path.sep)),
        phash: row.type === 'image' ? parsePhashJson(row.phashJson) : null,
        sha256: null, fileSize: row.fileSize ?? undefined
      });
    }
    if (rows.length < 500) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function normalizeScanLibraries(input: string | DuplicateScanLibrary[]): DuplicateScanLibrary[] {
  if (typeof input === 'string') {
    return [{ id: FALLBACK_SCAN_LIBRARY_ID, name: path.basename(input), path: input }];
  }
  return input.filter((lib) => typeof lib.path === 'string' && lib.path.trim().length > 0);
}

export async function checkImportDuplicates(
  libraryRoot: string,
  absolutePaths: string[]
): Promise<ImportDuplicateMatchDto[]> {
  const imagePaths = absolutePaths.filter(isImagePath);
  if (imagePaths.length === 0) return [];

  const index = buildLibraryImageIndex(libraryRoot);
  if (index.length === 0) return [];

  const shaByCardId = new Map<string, string>();
  const matches: ImportDuplicateMatchDto[] = [];

  for (const incomingPath of imagePaths) {
    let st;
    try {
      st = await stat(incomingPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;

    let incomingSha: string | null | undefined;
    let incomingPhash: ImageDupFingerprint | null = null;
    try {
      incomingPhash = await computeImagePhash(incomingPath);
    } catch {
      incomingPhash = null;
    }

    const incoming = incomingPhash ? prepareFingerprint(incomingPhash) : null;
    let best: ImportDuplicateMatchDto | null = null;

    let lastYield = performance.now();
    for (const card of index) {
      if (performance.now() - lastYield > 8) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        lastYield = performance.now();
      }
      let cardSha = '';
      if (!card.fileSize || card.fileSize < 0 || card.fileSize === st.size) {
        if (incomingSha === undefined) incomingSha = await sha256File(incomingPath);
        if (incomingSha) {
          cardSha = shaByCardId.get(card.id) ?? (await sha256File(card.originalAbs)) ?? '';
          shaByCardId.set(card.id, cardSha);
        }
      }

      const exactSha256 = !!incomingSha && incomingSha === cardSha;
      const similarity = exactSha256 ? 100 : incoming && card.phash
        ? visualScore(incoming, card.phash, IMPORT_DUPLICATE_THRESHOLD_PCT)
        : 0;

      if (!meetsImportThreshold(similarity, exactSha256)) continue;

      const candidate: ImportDuplicateMatchDto = {
        path: incomingPath,
        existingCardId: card.id,
        similarity: exactSha256 ? 100 : Math.round(similarity * 10) / 10,
        matchKind: matchKindFromSimilarity(similarity, exactSha256)
      };

      if (!best || candidate.similarity > best.similarity) {
        best = candidate;
      }
    }

    if (best) matches.push(best);
  }

  return matches;
}

export async function isExactDuplicateIncomingFile(
  libraryRoot: string,
  absolutePath: string
): Promise<boolean> {
  if (isVideoMediaPath(absolutePath)) {
    return (await findExactDuplicateVideoCard(libraryRoot, absolutePath)) != null;
  }
  if (!isImagePath(absolutePath)) return false;
  return (await findExactFile(libraryRoot, absolutePath, 'image')) !== null;
}

/**
 * Полный проход поиска дублей с колбэком прогресса, поддержкой отмены и
 * подсчётом статистики (сколько карточек просканировано, сколько места
 * освободит слияние). Экономия оценивается как сумма меньшего файла в паре.
 */
export async function runDuplicateScan(
  libraryRootOrLibraries: string | DuplicateScanLibrary[],
  thresholdPct: number,
  options?: {
    excludeSessionSkipped?: boolean;
    onProgress?: (progress: DuplicateScanProgress) => void;
    yieldToNavigation?: boolean;
    background?: boolean;
    intraSkippedByLibrary?: Map<string, Set<string>>;
    crossSkipped?: Set<string>;
  }
): Promise<DuplicateScanResult> {
  currentScan?.abort();
  const controller = new AbortController();
  currentScan = controller;
  try {
    return await scanLibraries(libraryRootOrLibraries, thresholdPct, options, controller.signal);
  } finally {
    if (currentScan === controller) currentScan = undefined;
  }
}

async function scanLibraries(
  libraryRootOrLibraries: string | DuplicateScanLibrary[],
  thresholdPct: number,
  options: Parameters<typeof runDuplicateScan>[2],
  signal: AbortSignal
): Promise<DuplicateScanResult> {
  const libraries = normalizeScanLibraries(libraryRootOrLibraries);
  const intraSkippedByLibrary = options?.intraSkippedByLibrary ?? new Map<string, Set<string>>();
  if (!options?.intraSkippedByLibrary && libraries.length === 1) {
    const only = libraries[0]!;
    intraSkippedByLibrary.set(
      only.id,
      new Set(listSkippedDuplicatePairs(only.path).map(([a, b]) => pairKey(a, b)))
    );
  }
  const crossSkipped = options?.crossSkipped ?? new Set<string>();
  const session = options?.excludeSessionSkipped === false ? new Set<string>() : sessionSkippedPairs;
  const yieldToNavigation = options?.yieldToNavigation !== false;

  const index: DuplicateScanIndexItem[] = [];
  for (const lib of libraries) {
    await appendScanIndex(lib, index, signal);
  }
  const totalCards = index.length;
  const sizeByKey = new Map<string, number>();
  // Distinct sizes cannot be byte-identical. Unknown sizes require
  // checking all originals so that a known/unknown pair is still found.
  const sizes = new Set<number>();
  const repeated = new Set<number>();
  let unknownSize = false;
  for (const item of index) {
    if (signal.aborted) break;
    if (!item.fileSize) {
      item.fileSize = await stat(item.originalAbs).then((info) => info.size, () => undefined);
    }
    sizeByKey.set(`${item.libraryId}:${item.id}`, item.fileSize ?? 0);
    if (item.fileSize === undefined) unknownSize = true;
    else if (sizes.has(item.fileSize)) repeated.add(item.fileSize);
    else sizes.add(item.fileSize);
  }
  const matcher = createDuplicateMatcher(thresholdPct, (a, b) =>
    isIndexPairSkipped(a, b, intraSkippedByLibrary, crossSkipped, session)
  );
  let scannedCards = 0;
  let lastYield = performance.now();
  let lastProgress = lastYield;
  let reportedMatch = false;
  options?.onProgress?.({ scannedCards, totalCards, duplicatesFound: 0 });
  for (const item of index) {
    if (signal.aborted) break;
    if (unknownSize || repeated.has(item.fileSize!)) {
      item.sha256 = await sha256File(item.originalAbs, signal);
      if (signal.aborted) break;
    }
    matcher.add(item);
    scannedCards++;
    const now = performance.now();
    if (now - lastProgress >= 80 || scannedCards === totalCards || (!reportedMatch && matcher.count)) {
      reportedMatch = matcher.count > 0;
      options?.onProgress?.({ scannedCards, totalCards, duplicatesFound: matcher.count });
      lastProgress = now;
    }
    if (now - lastYield >= 8) {
      if (options?.background) await new Promise((resolve) => setTimeout(resolve, 12));
      else await new Promise<void>((resolve) => setImmediate(resolve));
      if (yieldToNavigation) await waitForNavigationIpc();
      lastYield = performance.now();
    }
  }
  const cancelled = signal.aborted;
  const pairs = cancelled ? [] : matcher.finish();
  if (!cancelled) cachedScanPairs = pairs;

  let spaceSavedBytes = 0;
  for (const pair of pairs) {
    const sizeA = sizeByKey.get(`${pair.libraryIdA}:${pair.cardIdA}`) ?? 0;
    const sizeB = sizeByKey.get(`${pair.libraryIdB}:${pair.cardIdB}`) ?? 0;
    spaceSavedBytes += Math.min(sizeA, sizeB);
  }

  return {
    pairs,
    scannedCards: cancelled ? scannedCards : totalCards,
    totalCards,
    spaceSavedBytes,
    cancelled
  };
}

export async function scanDuplicatePairs(
  libraryRoot: string,
  thresholdPct: number,
  options?: { excludeSessionSkipped?: boolean }
): Promise<DuplicatePairDto[]> {
  const result = await runDuplicateScan(libraryRoot, thresholdPct, {
    excludeSessionSkipped: options?.excludeSessionSkipped
  });
  return result.pairs;
}

export async function probeIncomingFileMetadata(absolutePath: string): Promise<{
  format: string;
  width?: number;
  height?: number;
  fileSize?: number;
  fileCreatedAt?: string;
} | null> {
  if (!isImagePath(absolutePath)) return null;
  try {
    const st = await stat(absolutePath);
    if (!st.isFile()) return null;
    const ext = path.extname(absolutePath).slice(1).toLowerCase();
    let width: number | undefined;
    let height: number | undefined;
    try {
      const sharp = (await import('sharp')).default;
      const meta = await sharp(absolutePath).metadata();
      width = meta.width ?? undefined;
      height = meta.height ?? undefined;
    } catch {
      /* ignore */
    }
    const birthMs = st.birthtimeMs ?? st.birthtime.getTime();
    const fileCreatedAt =
      Number.isFinite(birthMs) && birthMs > 0 ? new Date(birthMs).toISOString() : st.mtime.toISOString();
    return {
      format: ext,
      width,
      height,
      fileSize: st.size,
      fileCreatedAt
    };
  } catch {
    return null;
  }
}

export async function scanForDuplicateFilesAfterImport(): Promise<boolean> {
  if (duplicatesNotifiedThisSession || scanInFlight || currentScan) return false;

  const prefs = readAppPreferencesSync();
  if (!prefs.notifyDuplicatesFound) return false;

  const libraryRoot = readLibraryRootSync();
  if (!libraryRoot) return false;

  scanInFlight = true;
  try {
    const result = await runDuplicateScan(libraryRoot, BACKGROUND_DUPLICATE_THRESHOLD_PCT, { background: true });
    if (result.cancelled || !result.pairs.length || libraryRoot !== readLibraryRootSync()) return false;
    alertResult = { root: libraryRoot, result };
    duplicatesNotifiedThisSession = true;
    return true;
  } catch {
    return false;
  } finally {
    scanInFlight = false;
  }
}

export async function getDuplicateThresholdFromSystem(libraryRoot: string): Promise<number> {
  try {
    const sys = await getSystemData(libraryRoot);
    if (sys && typeof sys.duplicateSimilarityThresholdPct === 'number') {
      return Math.min(100, Math.max(50, sys.duplicateSimilarityThresholdPct));
    }
  } catch {
    /* ignore */
  }
  return 85;
}

export { IMPORT_DUPLICATE_THRESHOLD_PCT };
