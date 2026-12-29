import { app, BrowserWindow } from 'electron';
import path from 'node:path';

import { readAppPreferences } from '../appPreferences';
import { readLibraryRootFromDisk } from '../libraryRootConfig';
import {
  ensureLibraryReady,
  getCardByIdFromDb,
  listAllTags,
  listCategories,
  updateCardInStorage
} from '../storage/libraryStorage';
import { cosineSimilarity } from '../storage/cardEmbeddings';
import { createCategory, createTag } from '../mcp/tagCatalogService';
import { resolveQwenTags } from './qwenTags';
import { predictWdTags, type WdPrediction } from './wdTagger';
import { predictWdTagsCached } from './wdPredictionCache';
import { getActiveLibraryRoot, getLibraryDb } from '../storage/db';
import { completeAutoTag, getAutoTagGeneration } from './autoTagQueue';
import { matchWdCatalog } from './wdTaggerCore';
import { captionImageViaServer } from './llamaCppBridge';
import { parseTagGroups, selectTagGroups, type TagGroups } from './structuredTags';
import { embedTagInWorker } from './aiWorkerBridge';
import { resolveVisionFrames } from './visionFrames';
import {
  AUTO_CREATED_CATEGORY_NAME,
  acceptsTagMatch,
  buildAutoTagPrompt,
  matchCandidatesExact,
  normalizeTagCandidate,
  tagMatchTexts,
  volumeParamsForAutoTag,
  type SuggestTagCatalogEntry,
  type SuggestTagsMatch
} from './suggestTagsCore';

export type SuggestTagsResult =
  | {
      ok: true;
      cardId: string;
      candidates: string[];
      groups: TagGroups;
      matched: SuggestTagsMatch[];
      tagIds: string[];
      createdCount: number;
      sources: { primary: 'ok' | 'empty' | 'error'; wd: 'ok' | 'empty' | 'error' | 'disabled'; matching: 'ok' | 'error' };
      warnings: string[];
      ambiguous: string[];
      /** Кандидаты без match в каталоге (когда create отключён / MCP dry-run). */
      proposedNew: string[];
    }
  | { ok: false; error: string };

export {
  AUTO_CREATED_CATEGORY_NAME,
  buildAutoTagPrompt,
  matchCandidatesExact,
  normalizeTagCandidate,
  parseTagCandidates,
  tagMatchTexts,
  videoFrameOffsetsMs,
  volumeParamsForAutoTag,
  type SuggestTagCatalogEntry,
  type SuggestTagsMatch,
  type AutoTagVolumeParams
} from './suggestTagsCore';

const textEmbedCache = new Map<string, Float32Array>();

async function embedText(text: string): Promise<Float32Array> {
  const key = normalizeTagCandidate(text);
  const cached = textEmbedCache.get(key);
  if (cached) return cached;
  const vector = await embedTagInWorker(text);
  const arr = Float32Array.from(vector);
  textEmbedCache.set(key, arr);
  return arr;
}

export async function matchCandidatesByEmbedding(
  candidates: string[],
  tags: SuggestTagCatalogEntry[],
  options: { minSimilarity: number; usedIds: Set<string> }
): Promise<{ matched: SuggestTagsMatch[]; unmatched: string[]; ambiguous: string[] }> {
  if (candidates.length === 0 || tags.length === 0) {
    return { matched: [], unmatched: [...candidates], ambiguous: [] };
  }

  const tagVectors: Array<{ id: string; name: string; vectors: Float32Array[] }> = [];
  for (const tag of tags) {
    const texts = tagMatchTexts(tag);
    const vectors: Float32Array[] = [];
    for (const text of texts) {
      vectors.push(await embedText(text));
    }
    if (vectors.length > 0) {
      tagVectors.push({ id: tag.id, name: tag.name, vectors });
    }
  }

  const matched: SuggestTagsMatch[] = [];
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  for (const candidate of candidates) {
    const candVec = await embedText(candidate);
    let best: SuggestTagsMatch | null = null;
    let runnerUp = 0;
    for (const tag of tagVectors) {
      let score = 0;
      for (const vector of tag.vectors) {
        score = Math.max(score, cosineSimilarity(candVec, vector));
      }
      if (!best || score > best.score) {
        runnerUp = best?.score ?? 0;
        best = { tagId: tag.id, name: tag.name, score, via: 'embedding' };
      } else {
        runnerUp = Math.max(runnerUp, score);
      }
    }
    if (best && best.score >= options.minSimilarity) {
      // Do not create a duplicate when two catalog entries are nearly tied.
      if (!acceptsTagMatch(best.score, runnerUp, options.minSimilarity)) { ambiguous.push(candidate); continue; }
      // A synonym of an already assigned tag must not create another catalog entry.
      if (options.usedIds.has(best.tagId)) continue;
      options.usedIds.add(best.tagId);
      matched.push(best);
    } else {
      unmatched.push(candidate);
    }
  }
  return { matched, unmatched, ambiguous };
}

export function ensureAutoCreatedCategory(libraryRoot: string) {
  const existing = listCategories(libraryRoot).find(
    (c) => normalizeTagCandidate(c.name) === normalizeTagCandidate(AUTO_CREATED_CATEGORY_NAME)
  );
  if (existing) return existing;
  return createCategory(libraryRoot, {
    name: AUTO_CREATED_CATEGORY_NAME,
    colorHex: '#64748B',
    weight: 'low',
    description: 'Метки, созданные автоматически. Можно перенести в свои категории.',
    allowReservedName: true
  });
}

function createTagsFromCandidates(
  libraryRoot: string,
  candidates: string[],
  usedIds: Set<string>,
  limit: number
): SuggestTagsMatch[] {
  if (limit <= 0 || candidates.length === 0) return [];
  const category = ensureAutoCreatedCategory(libraryRoot);
  const created: SuggestTagsMatch[] = [];
  const remaining = [...candidates];

  while (created.length < limit && remaining.length > 0) {
    const name = remaining.shift()!;
    const norm = normalizeTagCandidate(name);
    if (!norm) continue;

    const allTags = listAllTags(libraryRoot);
    const existing = allTags.find((t) => normalizeTagCandidate(t.name) === norm);
    if (existing) {
      if (!usedIds.has(existing.id)) {
        usedIds.add(existing.id);
        created.push({ tagId: existing.id, name: existing.name, score: 0.9, via: 'exact' });
      }
      continue;
    }

    try {
      const tag = createTag(libraryRoot, {
        categoryId: category.id,
        name: name.trim(),
        allowAutoCreatedCategory: true
      });
      usedIds.add(tag.id);
      created.push({ tagId: tag.id, name: tag.name, score: 0.55, via: 'created' });
      clearAutoTagNameEmbedCache();
    } catch {
      const again = listAllTags(libraryRoot).find((t) => normalizeTagCandidate(t.name) === norm);
      if (again && !usedIds.has(again.id)) {
        usedIds.add(again.id);
        created.push({ tagId: again.id, name: again.name, score: 0.9, via: 'exact' });
      }
    }
  }

  return created;
}

export type SuggestTagsOptions = {
  /**
   * Создавать несматченные метки в «Автоматически созданные метки».
   * Для MCP read-only передавайте false — тогда они уйдут в `proposedNew`.
   * По умолчанию — как в настройках (`reuse_create`).
   */
  allowCreate?: boolean;
  /** Control WD cache use; read-only suggestions never write it. */
  cacheWd?: boolean;
  /** Prevent stale background jobs from applying or creating tags after a new enqueue. */
  expectedGeneration?: number | null;
};

export async function suggestTagsForCard(
  cardId: string,
  options: SuggestTagsOptions = {}
): Promise<SuggestTagsResult> {
  const prefs = await readAppPreferences();
  if (!prefs.aiAutoTagEnabled) {
    return {
      ok: false,
      error: 'Включите автотегирование в Настройки → Автотеги.'
    };
  }
  if (!prefs.aiAutoTagModelInstalled) {
    return {
      ok: false,
      error: 'Установите модель автотегов в Настройки → Автотеги.'
    };
  }

  const userData = app.getPath('userData');
  const qwen = resolveQwenTags(userData);
  const primaryAvailable = Boolean(qwen);

  const root = await readLibraryRootFromDisk();
  if (!root) return { ok: false, error: 'Библиотека не открыта.' };
  await ensureLibraryReady(root);

  const vision = await resolveVisionFrames(root, cardId, { tempPrefix: '_autotag_frame' });
  if ('error' in vision) {
    return {
      ok: false,
      error:
        vision.error === 'Доступно только для изображений и видео.'
          ? 'Автотегирование доступно только для изображений и видео.'
          : vision.error
    };
  }

  // Не конкурировать с навигацией UI и сериализовать JoyCaption с индексацией.
  const { waitForNavigationIpc } = await import('../ipcNavigationPriority');
  await waitForNavigationIpc();

  const volume = volumeParamsForAutoTag(prefs.aiAutoTagVolume, prefs.aiAutoTagPrecision);
  const resources = {
    threads: prefs.aiThreads,
    gpuLayers: prefs.aiGpuLayers,
    maxRamMb: prefs.aiMaxRamMb
  };

  const promptPerFrame = Math.max(
    3,
    Math.ceil(volume.promptCount / Math.max(1, vision.framePaths.length))
  );
  const frames: TagGroups[] = [];
  const wdPredictions: WdPrediction[] = [];
  let captionError: string | null = primaryAvailable ? null : 'Основная модель авто-меток недоступна.';
  let wdError: string | null = null;
  let matchingError: string | null = null;

  try {
    for (const [frameIndex, framePath] of vision.framePaths.entries()) {
      let rawCaption: string;
      try {
        if (!primaryAvailable) throw new Error('Основная модель авто-меток недоступна.');
        const prompt = buildAutoTagPrompt(promptPerFrame);
        rawCaption = await captionImageViaServer(userData, qwen!.weights, qwen!.projector, framePath, resources, prompt, undefined, 'tags');
        frames.push(parseTagGroups(rawCaption));
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        captionError = /ECONNREFUSED|fetch failed|caption failed/i.test(raw)
          ? 'Модель сейчас занята или не отвечает. Подождите окончания индексации и попробуйте снова.'
          : raw;
      }
      {
        const cacheDb = options.cacheWd !== false && options.allowCreate !== false && getActiveLibraryRoot() === path.resolve(root) ? getLibraryDb() : null;
        try { wdPredictions.push(...await (cacheDb
          ? predictWdTagsCached(cacheDb, cardId, frameIndex, userData, framePath)
          : predictWdTags(userData, framePath))); }
        catch (error) { wdError = `Не удалось запустить WD Tagger: ${String(error)}`; }
      }
    }
  } finally {
    await vision.cleanup();
  }

  const activeRoot = await readLibraryRootFromDisk();
  if (!activeRoot || path.resolve(activeRoot) !== path.resolve(root)) return { ok: false, error: 'Библиотека изменилась во время анализа.' };

  const groups = selectTagGroups(frames, volume.promptCount);
  const candidates = Object.values(groups).flat();
  const tags: SuggestTagCatalogEntry[] = listAllTags(root).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description
  }));

  const exact = matchCandidatesExact(candidates, tags);
  const usedIds = new Set(exact.matched.map((m) => m.tagId));
  let embeddingMatches: SuggestTagsMatch[] = [];
  let embeddingAmbiguous: string[] = [];
  let stillUnmatched = exact.unmatched;

  if (volume.minSimilarity < 1 && tags.length > 0 && stillUnmatched.length > 0) {
    try {
      const embedResult = await matchCandidatesByEmbedding(stillUnmatched, tags, {
        minSimilarity: volume.minSimilarity,
        usedIds
      });
      embeddingMatches = embedResult.matched;
      stillUnmatched = embedResult.unmatched;
      embeddingAmbiguous = embedResult.ambiguous;
    } catch (error) {
      matchingError = 'Не удалось сопоставить метки через Multilingual E5 Small: ' + String(error);
      // Unknown candidates must not become new tags without semantic deduplication.
      stillUnmatched = [];
    }
  }

  // WD candidates only reuse unambiguous catalog entries; never create English booru tags.
  const wdMatches = matchWdCatalog(wdPredictions, tags, usedIds);
  const wdAmbiguous = matchCandidatesExact(wdPredictions.map(prediction => prediction.name), tags).ambiguous;
  if (!candidates.length && !wdMatches.length && !wdAmbiguous.length) {
    return { ok: false, error: [captionError, wdError].filter(Boolean).join(' ') || 'Модели не вернули подходящих меток из каталога.' };
  }

  const allowCreate =
    options.allowCreate !== undefined
      ? options.allowCreate
      : prefs.aiAutoTagCatalogMode === 'reuse_create';

  const currentRoot = await readLibraryRootFromDisk();
  if (!currentRoot || path.resolve(currentRoot) !== path.resolve(root)) return { ok: false, error: 'Библиотека изменилась во время сопоставления меток.' };
  if (options.expectedGeneration != null) {
    const activeDb = getActiveLibraryRoot() === path.resolve(root) ? getLibraryDb() : null;
    if (!activeDb || getAutoTagGeneration(activeDb, cardId) !== options.expectedGeneration) return { ok: false, error: 'Карточка изменилась во время анализа.' };
  }

  let createdMatches: SuggestTagsMatch[] = [];
  const primaryMatches = [...exact.matched, ...embeddingMatches];
  const wdQuota = Math.min(wdMatches.length, Math.max(1, Math.floor(volume.maxCandidates / 3)));
  const wdSelected = wdMatches.slice(0, wdQuota);
  const remainingSlots = Math.max(0, volume.maxCandidates - primaryMatches.length - wdSelected.length);
  if (allowCreate && remainingSlots > 0 && stillUnmatched.length > 0) {
    createdMatches = createTagsFromCandidates(root, stillUnmatched, usedIds, remainingSlots);
    stillUnmatched = stillUnmatched.filter(
      (c) => !createdMatches.some((m) => normalizeTagCandidate(m.name) === normalizeTagCandidate(c))
    );
  }

  const primarySlots = Math.max(0, volume.maxCandidates - wdSelected.length);
  const matched = [...primaryMatches.slice(0, primarySlots), ...wdSelected, ...createdMatches]
    .slice(0, volume.maxCandidates);
  const proposedNew = allowCreate ? [] : stillUnmatched.slice(0, remainingSlots);

  return {
    ok: true,
    cardId,
    candidates,
    groups,
    matched,
    tagIds: matched.map((m) => m.tagId),
    createdCount: createdMatches.filter((m) => m.via === 'created').length,
    sources: {
      primary: captionError ? 'error' : candidates.length ? 'ok' : 'empty',
      wd: wdError ? 'error' : wdPredictions.length ? 'ok' : 'empty',
      matching: matchingError ? 'error' : 'ok'
    },
    warnings: [captionError, wdError, matchingError].filter((value): value is string => Boolean(value)),
    ambiguous: [...new Set([...exact.ambiguous, ...embeddingAmbiguous, ...wdAmbiguous])],
    proposedNew
  };
}

/**
 * После heavy-индексации или для видео после импорта: suggest + merge меток.
 */
export async function applyAutoTagsAfterIndex(cardId: string, generation: number | null = null): Promise<{ added: number; created: number; retryable: boolean } | null> {
  const prefs = await readAppPreferences();
  if (!prefs.aiAutoTagEnabled || !prefs.aiAutoTagOnImport || !prefs.aiAutoTagModelInstalled) return null;

  const originalRoot = await readLibraryRootFromDisk();
  if (!originalRoot) return null;
  const result = await suggestTagsForCard(cardId, { cacheWd: true, expectedGeneration: generation });
  if (!result.ok) return { added: 0, created: 0, retryable: true };
  const retryable = result.sources.primary === 'error' || result.sources.wd === 'error' || result.sources.matching === 'error';
  if (result.tagIds.length === 0) return { added: 0, created: result.createdCount, retryable };

  const root = await readLibraryRootFromDisk();
  if (!root || path.resolve(root) !== path.resolve(originalRoot)) return null;
  const currentDb = getActiveLibraryRoot() === path.resolve(root) ? getLibraryDb() : null;
  if (generation !== null && (!currentDb || getAutoTagGeneration(currentDb, cardId) !== generation)) return null;
  const row = getCardByIdFromDb(root, cardId);
  if (!row) return null;

  const before = new Set(row.tagIds);
  const merged = [...new Set([...row.tagIds, ...result.tagIds])];
  const added = merged.filter((id) => !before.has(id)).length;
  if (added > 0) {
    await updateCardInStorage(root, cardId, { tagIds: result.tagIds }, 'automatic');
  }
  return { added, created: result.createdCount, retryable };
}

/**
 * Видео не проходит heavy-индексацию — автотег после импорта отдельным проходом.
 */
export async function applyAutoTagsForImportedVideos(
  cardIds: string[]
): Promise<{ cards: number; tags: number; created: number }> {
  const prefs = await readAppPreferences();
  const empty = { cards: 0, tags: 0, created: 0 };
  if (!prefs.aiAutoTagEnabled || !prefs.aiAutoTagOnImport || !prefs.aiAutoTagModelInstalled) return empty;

  const root = await readLibraryRootFromDisk();
  if (!root) return empty;

  let cards = 0;
  let tags = 0;
  let created = 0;

  for (const cardId of [...new Set(cardIds.filter(Boolean))]) {
    const row = getCardByIdFromDb(root, cardId);
    if (!row || row.type !== 'video') continue;
    try {
      const beforeDb = getActiveLibraryRoot() === path.resolve(root) ? getLibraryDb() : null;
      const generation = beforeDb ? getAutoTagGeneration(beforeDb, cardId) : null;
      const auto = await applyAutoTagsAfterIndex(cardId, generation);
      const activeDb = getActiveLibraryRoot() === path.resolve(root) ? getLibraryDb() : null;
      if (auto && !auto.retryable && activeDb && generation !== null) completeAutoTag(activeDb, cardId, generation);
      if (auto && (auto.added > 0 || auto.created > 0)) {
        if (auto.added > 0) cards += 1;
        tags += auto.added;
        created += auto.created;
      }
    } catch {
      /* не блокируем импорт */
    }
  }

  return { cards, tags, created };
}

export function broadcastAutoTagApplied(payload: { cards: number; tags: number; created: number }): void {
  if (payload.cards <= 0 && payload.tags <= 0) return;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('arc:auto-tag-applied', payload);
    }
  }
}

/** Сброс кэша эмбеддингов текстов меток (после изменений каталога). */
export function clearAutoTagNameEmbedCache(): void {
  textEmbedCache.clear();
}
