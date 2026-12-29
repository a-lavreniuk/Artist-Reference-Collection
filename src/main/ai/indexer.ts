import { BrowserWindow, app } from 'electron';
import path from 'path';

import { readAppPreferences } from '../appPreferences';
import { readLibraryRootFromDisk } from '../libraryRootConfig';
import {
  countEmbeddingsForModel,
  countHybridEmbeddingsForModel,
  countIndexableImageCards,
  deleteEmbeddingsForModel,
  listCardsMissingEmbedding,
  listCardsMissingHybridEmbedding,
  upsertCardEmbedding,
  upsertHybridCardEmbeddings
} from '../storage/cardEmbeddings';
import { getActiveLibraryRoot, getLibraryDb, openLibraryDb } from '../storage/db';
import { ensureLibraryReady } from '../storage/libraryStorage';
import { abortAiOp, beginAiOpAbort } from './aiOpAbort';
import { shouldRegenerateSearchCaption } from './captionReuse';
import { isIndexPauseError } from './indexPauseError';
import {
  captionForHeavyIndex,
  embedHeavyHybridForIndex,
  embedSearchImage,
  embedSearchTexts,
  isQwenSearchModel
} from './aiEmbeddingService';
import { initAiWorker, getModelsDir } from './aiWorkerBridge';
import {
  ensureModelsDirs,
  hasAnyInstalledSearchModel,
  isModelInstalled,
  sanitizeSearchModelId
} from './modelManager';
import type { IndexStatus, SearchModelId } from './types';
import { MODEL_CATALOG } from './types';
import { clearAiSearchCache, vectorFromNumbers } from './semanticSearch';
import { upsertCardAiCaption } from '../storage/cardAiCaption';
import { upsertCardAiCaptionFts } from '../storage/cardFts';
import { waitForNavigationIpc } from '../ipcNavigationPriority';
import { logAiIndexer, logAiIndexerError, logAiIndexerWarn } from './aiIndexerLog';
import { getCardAiCaption } from '../storage/cardAiCaption';
import { analyzeArtCard, listMissingArtAnalysis, countCompletedArtAnalysis, countArtAnalysisStatuses, resetUnknownArtAnalysis } from './artAnalysis';
import { enqueueAutoTag, completeAutoTag, getAutoTagGeneration, listPendingAutoTags, countPendingAutoTags } from './autoTagQueue';
import { resolveQwenTags } from './qwenTags';
import { waitForSearchActivity } from './searchActivity';
import { ART_VECTOR_LAYERS, artVectorTexts, countArtVectorProgress, getCachedArtVector, listArtVectorCandidates, saveArtVectors } from './artVectorIndex';
import {
  extractVisibleTextFromImage,
  mergeCaptionWithVisibleText
} from './visibleTextExtract';

let indexRunning = false;
let indexPaused = false;
let currentCardId: string | null = null;
let currentCardProgress: number | null = null;
let indexStage: IndexStatus['stage'] = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let activeSearchModelId: SearchModelId | null = null;
/** SigLIP 2 worker ready model id */
let workerReadyModelId: string | null = null;
let lastError: string | null = null;
let pendingCardIds: string[] = [];
let loopPromise: Promise<void> | null = null;
let lastBroadcastDone = 0;
let lastBroadcastTotal = 0;
let lastArtFailures = 0;

const IDLE_DELAY_MS = 15_000;
const BATCH_SIZE = 8;
const HEAVY_BATCH_SIZE = 1;
const INTRA_CARD_BROADCAST_MIN_MS = 300;

let lastIntraCardBroadcastAt = 0;
let intraCardBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
const skippedCardIds = new Set<string>();

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function broadcastProgress(done: number, total: number, running?: boolean): void {
  lastBroadcastDone = done;
  lastBroadcastTotal = total;
  broadcast('arc:ai-index-progress', {
    done,
    total,
    running: running ?? (indexRunning && !indexPaused),
    currentCardId,
    currentCardProgress,
    stage: indexStage
  });
}

function flushIntraCardBroadcast(): void {
  intraCardBroadcastTimer = null;
  lastIntraCardBroadcastAt = Date.now();
  broadcastProgress(lastBroadcastDone, lastBroadcastTotal, true);
}

function setCurrentCardProgress(percent: number | null): void {
  if (percent == null || !Number.isFinite(percent)) {
    currentCardProgress = null;
  } else {
    currentCardProgress = Math.max(0, Math.min(100, Math.round(percent)));
  }
  if (!indexRunning) return;

  const force = percent === 0 || percent === 100;
  const now = Date.now();
  if (!force && now - lastIntraCardBroadcastAt < INTRA_CARD_BROADCAST_MIN_MS) {
    if (!intraCardBroadcastTimer) {
      intraCardBroadcastTimer = setTimeout(
        flushIntraCardBroadcast,
        INTRA_CARD_BROADCAST_MIN_MS - (now - lastIntraCardBroadcastAt)
      );
    }
    return;
  }

  if (intraCardBroadcastTimer) {
    clearTimeout(intraCardBroadcastTimer);
    intraCardBroadcastTimer = null;
  }
  lastIntraCardBroadcastAt = now;
  broadcastProgress(lastBroadcastDone, lastBroadcastTotal, true);
}

function broadcastComplete(indexed: number, total: number): void {
  broadcast('arc:ai-index-complete', { indexed, total });
}

function broadcastError(message: string, fallback?: boolean): void {
  broadcast('arc:ai-error', { message, fallback: Boolean(fallback) });
}

/** Qwen hybrid search needs JoyCaption text in ai_caption — independent of user description toggle. */
function needsSearchCaption(searchModelId: SearchModelId): boolean {
  return isQwenSearchModel(searchModelId);
}

function usesHybridIndex(searchModelId: SearchModelId): boolean {
  return needsSearchCaption(searchModelId);
}

async function openLibraryDbSafe(): Promise<{ root: string; db: NonNullable<ReturnType<typeof getLibraryDb>> } | null> {
  const root = await readLibraryRootFromDisk();
  if (!root) {
    lastError = 'Библиотека не выбрана';
    return null;
  }
  const resolved = path.resolve(root);
  await ensureLibraryReady(resolved);
  const db = requireLibraryDb(resolved);
  return { root: resolved, db };
}

function requireLibraryDb(root: string): NonNullable<ReturnType<typeof getLibraryDb>> {
  const existing = getLibraryDb();
  if (existing && getActiveLibraryRoot() !== path.resolve(root)) {
    throw new Error('Библиотека изменилась во время фоновой обработки.');
  }
  if (existing) {
    try {
      existing.prepare('SELECT 1 AS ok').get();
      return existing;
    } catch {
      /* connection closed */
    }
  }
  return openLibraryDb(root);
}

export function getIndexerError(): string | null {
  if (indexRunning && !indexPaused) return null;
  return lastError;
}

export function getActiveAiModelId(): string | null {
  return activeSearchModelId;
}

export function getActiveSearchModelId(): SearchModelId | null {
  return activeSearchModelId;
}

/** @deprecated */
export function getActiveAiTier(): 'light' | 'heavy' | null {
  if (!activeSearchModelId) return null;
  return isQwenSearchModel(activeSearchModelId) ? 'heavy' : 'light';
}

export function setActiveSearchModel(modelId: SearchModelId | null): void {
  activeSearchModelId = modelId;
}

/** @deprecated */
export function setActiveAiTier(_tier: 'light' | 'heavy' | null, modelId: string | null): void {
  activeSearchModelId = modelId ? sanitizeSearchModelId(modelId) : null;
}

export function resetWorkerReadyState(): void {
  workerReadyModelId = null;
}

function countIndexedForModel(
  db: NonNullable<ReturnType<typeof getLibraryDb>>,
  modelId: SearchModelId
): number {
  if (usesHybridIndex(modelId)) {
    return countHybridEmbeddingsForModel(db, modelId);
  }
  return countEmbeddingsForModel(db, modelId);
}

function listMissingForModel(
  db: NonNullable<ReturnType<typeof getLibraryDb>>,
  modelId: SearchModelId,
  limit: number
): string[] {
  if (usesHybridIndex(modelId)) {
    return listCardsMissingHybridEmbedding(db, modelId, limit);
  }
  return listCardsMissingEmbedding(db, modelId, limit);
}

export function isIndexingInFlight(): boolean {
  return indexRunning;
}

export function isIndexingPaused(): boolean {
  return indexPaused;
}

export async function waitForIndexingLoopIdle(): Promise<void> {
  if (loopPromise) await loopPromise;
}

export async function getIndexStatus(): Promise<IndexStatus> {
  const opened = await openLibraryDbSafe();
  const prefs = await readAppPreferences();
  const modelId = sanitizeSearchModelId(prefs.aiSearchModelId ?? activeSearchModelId);
  const vectorProgress = opened ? countArtVectorProgress(opened.db, modelId) : null;
  const artStatuses = opened ? countArtAnalysisStatuses(opened.db) : null;
  const total = indexStage === 'art-vectors' ? vectorProgress?.total ?? 0 : (opened ? countIndexableImageCards(opened.db) : 0);
  const indexed = indexStage === 'art-vectors' ? vectorProgress?.indexed ?? 0 : (opened ? (indexStage === 'art'
    ? countCompletedArtAnalysis(opened.db, Boolean(resolveQwenTags(app.getPath('userData'))))
    : countIndexedForModel(opened.db, modelId)) : 0);
  return {
    indexed,
    total,
    running: indexRunning,
    paused: indexPaused,
    currentCardId,
    currentCardProgress,
    stage: indexStage,
    artIndexed: opened ? countCompletedArtAnalysis(opened.db, Boolean(resolveQwenTags(app.getPath('userData')))) : 0,
    artTotal: opened ? countIndexableImageCards(opened.db) : 0,
    artFailed: lastArtFailures,
    artUnknown: artStatuses?.unknown ?? 0,
    artFallback: artStatuses?.fallback ?? 0,
    autoTagPending: opened && prefs.aiAutoTagEnabled && prefs.aiAutoTagOnImport ? countPendingAutoTags(opened.db) : 0,
    artVectorIndexed: vectorProgress?.indexed ?? 0,
    artVectorTotal: vectorProgress?.total ?? 0
  };
}

export function resolveImageAbsPath(
  libraryRoot: string,
  cardId: string,
  db: NonNullable<ReturnType<typeof getLibraryDb>>
): string | null {
  const row = db.prepare('SELECT original_rel, type FROM cards WHERE id = ?').get(cardId) as
    | { original_rel?: string; type?: string }
    | undefined;
  if (!row?.original_rel || row.type !== 'image') return null;
  return path.join(libraryRoot, row.original_rel);
}

async function ensureWorkerReady(): Promise<boolean> {
  const prefs = await readAppPreferences();
  if (!prefs.aiSearchEnabled && !prefs.aiSemanticSearchEnabled) return false;

  const userData = app.getPath('userData');
  const modelId = sanitizeSearchModelId(prefs.aiSearchModelId);
  if (!(await isModelInstalled(userData, modelId))) {
    lastError = 'Сначала скачайте модель поиска в Настройки → Умный поиск';
    return false;
  }

  const modelsDir = getModelsDir();
  await ensureModelsDirs(userData);

  try {
    if (modelId === 'siglip2-base-patch16-224') {
      if (workerReadyModelId === MODEL_CATALOG['search-siglip2'].id && activeSearchModelId === modelId) {
        return true;
      }
      const loaded = await initAiWorker('search-siglip2', modelsDir, {
        threads: prefs.aiThreads,
        gpuLayers: prefs.aiGpuLayers,
        maxRamMb: prefs.aiMaxRamMb
      });
      workerReadyModelId = loaded.modelId;
    }
    // Qwen hybrid: llama/JoyCaption installed via search or caption download paths.

    activeSearchModelId = modelId;
    lastError = null;
    return true;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    broadcastError(lastError, true);
    return false;
  }
}

type IndexingLoopOptions = {
  refreshCaptions?: boolean;
  skipAutoTags?: boolean;
};

export async function indexCardById(
  cardId: string,
  options?: { refreshCaption?: boolean }
): Promise<boolean> {
  const prefs = await readAppPreferences();
  const searchOn = prefs.aiSearchEnabled || prefs.aiSemanticSearchEnabled;
  if (!searchOn) {
    return false;
  }

  const opened = await openLibraryDbSafe();
  if (!opened) return false;

  const ready = await ensureWorkerReady();
  if (!ready || !activeSearchModelId) return false;

  const db = requireLibraryDb(opened.root);
  const imagePath = resolveImageAbsPath(opened.root, cardId, db);
  if (!imagePath) return false;

  const searchModelId = sanitizeSearchModelId(prefs.aiSearchModelId ?? activeSearchModelId);
  const buildSearchCaption = needsSearchCaption(searchModelId);
  let heavyLoadProgress = 5;

  try {
    setCurrentCardProgress(5);
    logAiIndexer('Индексация карточки', {
      cardId,
      searchModelId,
      searchCaption: buildSearchCaption
    });

    let caption = '';
    if (buildSearchCaption) {
      const existingCaption = (getCardAiCaption(db, cardId) ?? '').trim();
      if (!shouldRegenerateSearchCaption(existingCaption, options?.refreshCaption === true)) {
        caption = existingCaption;
        logAiIndexer('Описание уже есть — JoyCaption пропускаем', { cardId });
        setCurrentCardProgress(55);
      } else {
        indexStage = 'captions';
        if (!(await isModelInstalled(app.getPath('userData'), 'caption'))) {
          throw new Error('Модель описания Qwen3-VL-4B-Instruct не установлена');
        }
        const onHeavyStatus = (message: string) => {
          logAiIndexer(message, { cardId });
          heavyLoadProgress = Math.min(45, heavyLoadProgress + 2);
          setCurrentCardProgress(heavyLoadProgress);
        };
        caption = await captionForHeavyIndex(imagePath, onHeavyStatus);
        setCurrentCardProgress(48);

        // Qwen hybrid: second JoyCaption pass extracts on-image UI text into ai_caption.
        try {
          logAiIndexer('Извлечение видимого текста', { cardId, searchModelId });
          const onVisibleStatus = (message: string) => {
            logAiIndexer(message, { cardId });
            heavyLoadProgress = Math.min(54, Math.max(heavyLoadProgress, 48) + 1);
            setCurrentCardProgress(heavyLoadProgress);
          };
          const visibleText = await extractVisibleTextFromImage(imagePath, onVisibleStatus);
          caption = mergeCaptionWithVisibleText(caption, visibleText);
        } catch (err) {
          logAiIndexerWarn('Не удалось извлечь видимый текст — продолжаем с описанием', {
            cardId,
            error: err instanceof Error ? err.message : String(err)
          });
        }

        setCurrentCardProgress(55);
        const liveDb = requireLibraryDb(opened.root);
        upsertCardAiCaption(liveDb, cardId, caption);
        upsertCardAiCaptionFts(liveDb, cardId, caption);
      }
    } else {
      caption = getCardAiCaption(db, cardId) ?? '';
    }

    {
      indexStage = 'embeddings';
      const liveDb = requireLibraryDb(opened.root);

      if (usesHybridIndex(searchModelId)) {
        logAiIndexer('Гибридные эмбеддинги', { cardId, searchModelId });
        setCurrentCardProgress(65);
        const hybrid = await embedHeavyHybridForIndex(imagePath, caption, searchModelId);
        setCurrentCardProgress(85);
        upsertHybridCardEmbeddings(
          liveDb,
          cardId,
          searchModelId,
          vectorFromNumbers(hybrid.visual),
          vectorFromNumbers(hybrid.caption)
        );
      } else {
        const vector = await embedSearchImage(searchModelId, imagePath);
        setCurrentCardProgress(85);
        upsertCardEmbedding(liveDb, cardId, searchModelId, vectorFromNumbers(vector));
      }
    }

    clearAiSearchCache();
    lastError = null;
    setCurrentCardProgress(100);
    logAiIndexer('Карточка проиндексирована', { cardId });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    lastError = message;
    logAiIndexerError('Ошибка индексации карточки', err);
    setCurrentCardProgress(null);
    return false;
  } finally {
    indexStage = null;
  }
}

async function runIndexingLoop(
  extraCardIds: string[] = [],
  options?: IndexingLoopOptions
): Promise<void> {
  if (loopPromise) {
    if (extraCardIds.length > 0) {
      pendingCardIds.push(...extraCardIds);
    }
    return loopPromise;
  }

  if (extraCardIds.length > 0) {
    pendingCardIds.push(...extraCardIds);
  }

  const refreshCaptions = options?.refreshCaptions === true;
  const skipAutoTags = options?.skipAutoTags === true;

  loopPromise = (async () => {
    if (indexRunning) return;
    indexRunning = true;
    indexPaused = false;
    let lastIndexed = 0;
    let lastTotal = 0;

    try {
      const prefs = await readAppPreferences();
      const searchOn = prefs.aiSearchEnabled || prefs.aiSemanticSearchEnabled;
      if (!searchOn) return;

      const opened = await openLibraryDbSafe();
      if (!opened) return;

      const ready = await ensureWorkerReady();
      if (!ready || !activeSearchModelId) return;

      lastError = null;
      let db = opened.db;
      const modelId = sanitizeSearchModelId(prefs.aiSearchModelId ?? activeSearchModelId);
      let total = countIndexableImageCards(db);
      let indexed = countIndexedForModel(db, modelId);
      let didWork = false;
      let autoTagCards = 0;
      let autoTagTags = 0;
      let autoTagCreated = 0;
      const autoTagSkipped = new Set<string>();
      lastIndexed = indexed;
      lastTotal = total;
      logAiIndexer('Старт цикла индексации', {
        modelId,
        indexed,
        total,
        searchCaption: needsSearchCaption(modelId),
        refreshCaptions,
        skipAutoTags
      });
      broadcastProgress(indexed, total);

      let lastCountAt = performance.now();
      while (!indexPaused) {
        const queued = pendingCardIds.splice(0, pendingCardIds.length);
        const batchSize = needsSearchCaption(modelId) ? HEAVY_BATCH_SIZE : BATCH_SIZE;
        // Fetch past failures from this run so one bad file cannot block later cards.
        const missing = listMissingForModel(db, modelId, batchSize + skippedCardIds.size)
          .filter(id => !skippedCardIds.has(id)).slice(0, batchSize);
        const targets = [...new Set([...queued, ...missing])].filter((id) => !skippedCardIds.has(id));
        if (targets.length === 0) break;

        for (const cardId of targets) {
          if (indexPaused) break;
          await waitForNavigationIpc();
          if (indexPaused || getActiveLibraryRoot() !== opened.root) break;
          currentCardId = cardId;
          currentCardProgress = 0;
          lastError = null;
          broadcastProgress(indexed, total, true);
          beginAiOpAbort();
          if (!skipAutoTags && prefs.aiAutoTagEnabled && prefs.aiAutoTagOnImport) enqueueAutoTag(db, cardId, 'image');
          const ok = await indexCardById(cardId, { refreshCaption: refreshCaptions });
          if (ok) {
            didWork = true;
            if (!skipAutoTags && prefs.aiAutoTagEnabled && prefs.aiAutoTagOnImport) {
              try {
                await waitForSearchActivity();
                if (indexPaused) { pendingCardIds.unshift(cardId); break; }
                if (getActiveLibraryRoot() !== opened.root) break;
                const { applyAutoTagsAfterIndex } = await import('./suggestTags');
                const generation = getAutoTagGeneration(db, cardId);
                const auto = await applyAutoTagsAfterIndex(cardId, generation);
                if (auto && !auto.retryable && generation !== null) completeAutoTag(db, cardId, generation);
                else autoTagSkipped.add(cardId);
                if (auto && (auto.added > 0 || auto.created > 0)) {
                  indexStage = 'tags';
                  autoTagCards += auto.added > 0 ? 1 : 0;
                  autoTagTags += auto.added;
                  autoTagCreated += auto.created;
                }
              } catch (err) {
                autoTagSkipped.add(cardId);
                logAiIndexerWarn('Автотегирование после индексации не выполнено', {
                  cardId,
                  error: err instanceof Error ? err.message : String(err)
                });
              }
            }
          } else if (isIndexPauseError(lastError)) {
            autoTagSkipped.add(cardId);
            pendingCardIds.unshift(cardId);
            logAiIndexer('Карточка отложена — индексация приостановлена', { cardId });
          } else {
            autoTagSkipped.add(cardId);
            skippedCardIds.add(cardId);
            logAiIndexerWarn('Карточка пропущена до конца сессии индексации', {
              cardId,
              error: lastError
            });
            if (lastError) broadcastError(lastError);
          }
          db = requireLibraryDb(opened.root);
          // Keep per-card events, but limit library-wide counts during fast batches.
          // The final counts below are always read directly from the database.
          if (performance.now() - lastCountAt >= 500) {
            indexed = countIndexedForModel(db, modelId);
            total = countIndexableImageCards(db);
            lastCountAt = performance.now();
          }
          lastIndexed = indexed;
          lastTotal = total;
          broadcastProgress(indexed, total);
        }
      }

      // Checkpoint pending imports before work starts; resume them after a restart.
      while (!skipAutoTags && prefs.aiAutoTagEnabled && prefs.aiAutoTagOnImport && !indexPaused && pendingCardIds.length === 0 && getActiveLibraryRoot() === opened.root) {
        db = requireLibraryDb(opened.root);
        const cardId = listPendingAutoTags(db, autoTagSkipped.size + 1).find(id => !autoTagSkipped.has(id));
        if (!cardId) break;
        await waitForNavigationIpc();
        await waitForSearchActivity();
        if (indexPaused || getActiveLibraryRoot() !== opened.root) break;
        currentCardId = cardId;
        indexStage = 'tags';
        try {
          const { applyAutoTagsAfterIndex } = await import('./suggestTags');
          const generation = getAutoTagGeneration(db, cardId);
          const auto = await applyAutoTagsAfterIndex(cardId, generation);
          if (auto && !auto.retryable && generation !== null) completeAutoTag(db, cardId, generation);
          else autoTagSkipped.add(cardId);
          if (auto && (auto.added > 0 || auto.created > 0)) {
            autoTagCards += auto.added > 0 ? 1 : 0;
            autoTagTags += auto.added;
            autoTagCreated += auto.created;
            didWork = true;
          }
        } catch { autoTagSkipped.add(cardId); }
      }

      // Backfill existing cards without touching embeddings, captions, or user tags.
      // Failed cards are skipped for this run and retried on the next scheduled run.
      const artSkipped = new Set<string>();
      lastArtFailures = 0;
      const requireDescription = Boolean(resolveQwenTags(app.getPath('userData')));
      while (!indexPaused && pendingCardIds.length === 0) {
        if (getActiveLibraryRoot() !== opened.root) break;
        db = requireLibraryDb(opened.root);
        const candidates = listMissingArtAnalysis(db, artSkipped.size + 1, requireDescription);
        const cardId = candidates.find(id => !artSkipped.has(id));
        if (!cardId) break;
        await waitForNavigationIpc();
        await waitForSearchActivity();
        if (indexPaused || getActiveLibraryRoot() !== opened.root) break;
        const imagePath = resolveImageAbsPath(opened.root, cardId, db);
        if (!imagePath) { artSkipped.add(cardId); lastArtFailures = artSkipped.size; continue; }
        currentCardId = cardId;
        currentCardProgress = 0;
        indexStage = 'art';
        broadcastProgress(countCompletedArtAnalysis(db, requireDescription), total, true);
        beginAiOpAbort();
        try {
          await analyzeArtCard(db, cardId, imagePath, {
            threads: prefs.aiThreads, gpuLayers: prefs.aiGpuLayers, maxRamMb: prefs.aiMaxRamMb
          });
          clearAiSearchCache();
          didWork = true;
          broadcastProgress(countCompletedArtAnalysis(db, requireDescription), total, true);
        } catch (error) {
          if (indexPaused) break;
          artSkipped.add(cardId);
          lastArtFailures = artSkipped.size;
          logAiIndexerWarn('Художественный анализ отложен', { cardId, error: String(error) });
        }
      }

      // Process a small batch at a time while the embedding model is loaded.
      // Each card is committed atomically, and its source hash is the checkpoint.
      const vectorSkipped = new Set<string>();
      while (!indexPaused && pendingCardIds.length === 0 && getActiveLibraryRoot() === opened.root) {
        db = requireLibraryDb(opened.root);
        const candidates = listArtVectorCandidates(db, modelId, vectorSkipped.size + 12)
          .filter(row => !vectorSkipped.has(row.cardId)).slice(0, 12);
        if (!candidates.length) break;
        const memo = new Map<string, Float32Array>();
        const vectorProgress = countArtVectorProgress(db, modelId);
        let vectorIndexed = vectorProgress.indexed;
        for (const candidate of candidates) {
          if (indexPaused || pendingCardIds.length || getActiveLibraryRoot() !== opened.root) break;
          await waitForNavigationIpc();
          await waitForSearchActivity();
          if (indexPaused || pendingCardIds.length || getActiveLibraryRoot() !== opened.root) break;
          currentCardId = candidate.cardId;
          currentCardProgress = 0;
          indexStage = 'art-vectors';
          broadcastProgress(vectorIndexed, vectorProgress.total, true);
          beginAiOpAbort();
          try {
            const texts = artVectorTexts(candidate.raw);
            const vectors: Partial<Record<typeof ART_VECTOR_LAYERS[number], Float32Array>> = {};
            const missing = new Set<string>();
            for (const layer of ART_VECTOR_LAYERS) {
              if (!texts[layer]) continue;
              const vector = memo.get(texts[layer]) ?? getCachedArtVector(db, modelId, texts[layer]);
              if (vector) memo.set(texts[layer], vector);
              else missing.add(texts[layer]);
            }
            if (missing.size) {
              await waitForSearchActivity();
              if (indexPaused || getActiveLibraryRoot() !== opened.root) break;
              const requests = [...missing];
              const batch = await embedSearchTexts(modelId, requests, getModelsDir());
              if (batch.length !== requests.length) throw new Error('Invalid art vector batch');
              for (let i = 0; i < requests.length; i++) {
                const vector = Float32Array.from(batch[i]!);
                if (!vector.length || !vector.every(Number.isFinite) || !vector.some(n => n !== 0)) throw new Error('Invalid art vector');
                memo.set(requests[i]!, vector);
              }
            }
            for (const layer of ART_VECTOR_LAYERS) if (texts[layer]) vectors[layer] = memo.get(texts[layer]);
            if (indexPaused || getActiveLibraryRoot() !== opened.root) break;
            if (!saveArtVectors(db, candidate.cardId, modelId, candidate.raw, vectors)) continue;
            vectorIndexed++;
            broadcastProgress(vectorIndexed, vectorProgress.total, true);
            clearAiSearchCache();
            didWork = true;
          } catch (error) {
            if (indexPaused) break;
            vectorSkipped.add(candidate.cardId);
            lastArtFailures = artSkipped.size + vectorSkipped.size;
            logAiIndexerWarn('Вектор художественного анализа отложен', { cardId: candidate.cardId, error: String(error) });
          }
        }
      }

      db = requireLibraryDb(opened.root);
      indexed = countIndexedForModel(db, modelId);
      total = countIndexableImageCards(db);
      lastIndexed = indexed;
      lastTotal = total;
      if (didWork) {
        if (artSkipped.size + vectorSkipped.size === 0 && !indexPaused) broadcastComplete(indexed, total);
        else if (artSkipped.size + vectorSkipped.size > 0) broadcastError(`Художественный анализ: отложено ${artSkipped.size + vectorSkipped.size} карточек. Повторите индексирование позже.`);
        if (autoTagCards > 0 || autoTagCreated > 0) {
          const { broadcastAutoTagApplied } = await import('./suggestTags');
          broadcastAutoTagApplied({
            cards: autoTagCards,
            tags: autoTagTags,
            created: autoTagCreated
          });
        }
      }
    } finally {
      indexRunning = false;
      currentCardId = null;
      currentCardProgress = null;
      indexStage = null;
      broadcastProgress(lastIndexed, lastTotal, false);
      loopPromise = null;
      if (pendingCardIds.length > 0 && !indexPaused) {
        void runIndexingLoop([], { refreshCaptions, skipAutoTags });
      }
    }
  })();

  return loopPromise;
}

export async function runFullReindex(): Promise<void> {
  const opened = await openLibraryDbSafe();
  if (!opened) {
    throw new Error(lastError ?? 'Библиотека не выбрана');
  }

  const prefs = await readAppPreferences();
  const searchOn = prefs.aiSearchEnabled || prefs.aiSemanticSearchEnabled;
  if (searchOn) {
    const ready = await ensureWorkerReady();
    if (!ready || !activeSearchModelId) {
      throw new Error(lastError ?? 'Сначала установите модель поиска');
    }
  }

  indexPaused = true;
  if (loopPromise) {
    await loopPromise;
  }
  indexPaused = false;
  pendingCardIds.length = 0;
  skippedCardIds.clear();

  const db = requireLibraryDb(opened.root);
  const modelId = sanitizeSearchModelId(prefs.aiSearchModelId ?? activeSearchModelId);
  resetUnknownArtAnalysis(db);
  deleteEmbeddingsForModel(db, modelId);
  clearAiSearchCache();
  logAiIndexer('Полная переиндексация активной модели', { modelId });

  await runIndexingLoop([], { refreshCaptions: true, skipAutoTags: true });
}

export function pauseIndexing(): void {
  indexPaused = true;
  abortAiOp();
}

export function resumeIndexing(): void {
  indexPaused = false;
  scheduleIdleIndexing();
}

export function scheduleIdleIndexing(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    void runIndexingLoop();
  }, IDLE_DELAY_MS);
}

export function scheduleReindexForActiveModel(): void {
  cancelIdleIndexing();
  void runFullReindex().catch((err) => {
    lastError = err instanceof Error ? err.message : String(err);
    broadcastError(lastError);
  });
}

export function cancelIdleIndexing(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

export async function queueCardsForIndexing(cardIds: string[]): Promise<void> {
  const prefs = await readAppPreferences();
  if (cardIds.length === 0) return;
  const ids = cardIds.filter(Boolean);
  const userData = app.getPath('userData');

  if (prefs.aiAutoTagEnabled && prefs.aiAutoTagOnImport) {
    const opened = await openLibraryDbSafe();
    if (opened) for (const id of new Set(ids)) enqueueAutoTag(opened.db, id);
  }

  const searchOn = prefs.aiSearchEnabled || prefs.aiSemanticSearchEnabled;
  if (searchOn && (await hasAnyInstalledSearchModel(userData) || await isModelInstalled(userData, 'caption'))) {
    await runIndexingLoop(ids);
  }

  try {
    const { applyAutoTagsForImportedVideos, broadcastAutoTagApplied } = await import('./suggestTags');
    const auto = await applyAutoTagsForImportedVideos(ids);
    broadcastAutoTagApplied(auto);
  } catch {
    /* ignore */
  }
  try {
    const { applyVideoCaptionsAfterImport } = await import('./videoAiCaption');
    await applyVideoCaptionsAfterImport(ids);
  } catch {
    /* ignore */
  }
}
