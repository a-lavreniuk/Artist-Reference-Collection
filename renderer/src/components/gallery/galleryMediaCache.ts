import type { MainTabKey } from '../layout/navbarLayout';
import type { CardRecord } from '../../services/db';
import type { GridSize } from '../../layout/gridSizePreference';
import { resolveThumbTier, type ThumbTier } from '@arc-main-shared/thumbConstants';
import { readGalleryThumbPixelBudget } from './galleryThumbBudget';

export type MediaSectionTab = MainTabKey;

export type CardThumbResolveOptions = {
  /** Минимальная длинная сторона превью (ширина колонки × DPR). */
  requiredMaxSidePx?: number;
};

function effectiveRequiredMaxSidePx(options?: CardThumbResolveOptions): number | undefined {
  const explicit = options?.requiredMaxSidePx;
  if (explicit != null && explicit > 0) return explicit;
  const budget = readGalleryThumbPixelBudget();
  return budget > 0 ? budget : undefined;
}

function relForThumbTier(
  card: CardRecord,
  tier: ThumbTier
): string | undefined {
  const thumbS = card.thumbSRelativePath ?? card.thumbRelativePath;
  const thumbM = card.thumbMRelativePath ?? thumbS;
  const thumbL = card.thumbLRelativePath ?? thumbM ?? thumbS;
  if (tier === 'l') return thumbL;
  if (tier === 's') return thumbS;
  return thumbM;
}

export function cardThumbRel(
  card: CardRecord,
  gridSize: GridSize = 'm',
  options?: CardThumbResolveOptions
): string | null {
  const tier = resolveThumbTier(gridSize, effectiveRequiredMaxSidePx(options));
  const rel = relForThumbTier(card, tier);

  if (!rel || rel === 'legacy') {
    const fallback = card.originalRelativePath;
    if (!fallback || fallback === 'legacy') return null;
    return fallback;
  }
  return rel;
}

/** Совпадает с main/toFileUrlHelper — URL для индексных путей без IPC. */
const LIBRARY_CARD_MEDIA_REL =
  /^cards\/[^/]+\/(?:original\.[a-z0-9]+|(?:Meta\/)?thumb_[sml]\.[a-z0-9]+)$/i;

/** LRU-кэш URL превью; верхняя граница ~2× лимита карточек в памяти галереи. */
const MAX_MEDIA_URL_CACHE_ENTRIES = 1024;

const urlByRel = new Map<string, string>();

/** Только валидный HTTP(S) origin; `undefined` = ещё не удалось получить (не кэшируем null). */
let cachedMediaServerOrigin: string | undefined;

const FALLBACK_MEDIA_ORIGIN = 'arc-media://localhost';

function mediaCacheKey(rel: string, sect?: MediaSectionTab, libraryId?: string): string {
  const lib = libraryId ? `lib:${libraryId}\0` : '';
  return sect ? `${lib}${sect}\0${rel}` : `${lib}${rel}`;
}

function isUsableMediaOrigin(origin: string | null | undefined): origin is string {
  if (!origin) return false;
  const normalized = origin.replace(/\/$/, '');
  return normalized.startsWith('http://') || normalized.startsWith('https://');
}

function purgeFallbackOriginUrls(): void {
  for (const [key, href] of [...urlByRel.entries()]) {
    if (href.includes(FALLBACK_MEDIA_ORIGIN)) {
      urlByRel.delete(key);
    }
  }
}

function mediaServerOrigin(): string {
  if (isUsableMediaOrigin(cachedMediaServerOrigin)) {
    return cachedMediaServerOrigin.replace(/\/$/, '');
  }

  if (typeof window !== 'undefined' && window.arc?.getMediaServerOrigin) {
    const origin = window.arc.getMediaServerOrigin();
    if (isUsableMediaOrigin(origin)) {
      const normalized = origin.replace(/\/$/, '');
      const hadFallbackUrls = [...urlByRel.values()].some((href) =>
        href.includes(FALLBACK_MEDIA_ORIGIN)
      );
      cachedMediaServerOrigin = normalized;
      if (hadFallbackUrls) purgeFallbackOriginUrls();
      return normalized;
    }
  }

  // Не закрепляем null: следующий вызов снова спросит getMediaServerOrigin.
  return FALLBACK_MEDIA_ORIGIN;
}

/** Сбросить sticky origin и перечитать с main (после ошибки загрузки превью). */
export function refreshMediaServerOrigin(): string {
  cachedMediaServerOrigin = undefined;
  return mediaServerOrigin();
}

export function buildLibraryMediaUrl(
  rel: string,
  sect?: MediaSectionTab,
  cacheVersion?: string,
  libraryId?: string
): string | null {
  if (!rel || rel === 'legacy') return null;
  const relStable = rel.replace(/\\/g, '/');
  if (!LIBRARY_CARD_MEDIA_REL.test(relStable)) return null;
  const origin = mediaServerOrigin();
  const params = new URLSearchParams();
  params.set('rel', relStable);
  if (libraryId) params.set('lib', libraryId);
  if (sect) params.set('sect', sect);
  if (cacheVersion?.trim()) params.set('v', cacheVersion.trim());
  return `${origin}/?${params.toString()}`;
}

/** Абсолютный путь вне библиотеки — через staging-токен (?stg=), выданный main. */
export async function buildAbsMediaUrl(absPath: string): Promise<string | null> {
  if (!absPath?.trim()) return null;
  if (!window.arc?.registerMediaStagingToken) return null;
  const token = await window.arc.registerMediaStagingToken(absPath.trim());
  if (!token) return null;
  const u = new URL(`${mediaServerOrigin().replace(/\/$/, '')}/`);
  u.searchParams.set('stg', token);
  return u.href;
}

function setMediaUrlCache(key: string, href: string): void {
  if (urlByRel.has(key)) urlByRel.delete(key);
  urlByRel.set(key, href);
  while (urlByRel.size > MAX_MEDIA_URL_CACHE_ENTRIES) {
    const oldest = urlByRel.keys().next().value;
    if (!oldest) break;
    urlByRel.delete(oldest);
  }
}

function rememberMediaUrl(rel: string, href: string, sect?: MediaSectionTab, libraryId?: string): void {
  // Не кэшируем битые URL с fallback-origin — иначе они залипнут после появления реального origin.
  if (href.includes(FALLBACK_MEDIA_ORIGIN)) return;
  const key = mediaCacheKey(rel, sect, libraryId);
  setMediaUrlCache(key, href);
  const stable = rel.replace(/\\/g, '/');
  if (stable !== rel) setMediaUrlCache(mediaCacheKey(stable, sect, libraryId), href);
  if (!sect && !libraryId) {
    setMediaUrlCache(rel, href);
    if (stable !== rel) setMediaUrlCache(stable, href);
  }
}

function peekCachedMediaUrl(rel: string, sect?: MediaSectionTab, libraryId?: string): string | null {
  const stable = rel.replace(/\\/g, '/');
  if (sect || libraryId) {
    return (
      readMediaUrlCache(mediaCacheKey(rel, sect, libraryId)) ??
      readMediaUrlCache(mediaCacheKey(stable, sect, libraryId))
    );
  }
  return readMediaUrlCache(rel) ?? readMediaUrlCache(stable);
}

function readMediaUrlCache(key: string): string | null {
  const href = urlByRel.get(key);
  if (!href) return null;
  setMediaUrlCache(key, href);
  return href;
}

export function peekMediaUrl(rel: string): string | null {
  return readMediaUrlCache(rel);
}

export function cardOriginalRel(card: CardRecord): string | null {
  const rel = card.originalRelativePath || card.thumbRelativePath;
  if (!rel || rel === 'legacy') return null;
  return rel;
}

/** Thumb из кэша сетки; для видео в деталке превью не подставляется — только оригинал. */
export async function resolveCardDetailPreviewUrls(
  card: CardRecord,
  gridSize: GridSize,
  onThumb: (url: string) => void
): Promise<string | null> {
  const thumbRel = card.type === 'video' ? null : cardThumbRel(card, gridSize);
  const originalRel = cardOriginalRel(card);

  if (thumbRel) {
    const bust = card.dateModified;
    const peeked = peekCachedMediaUrl(thumbRel, undefined, card.libraryId) ?? peekMediaUrl(thumbRel);
    if (peeked) onThumb(peeked);
    else {
      const thumbHref =
        buildLibraryMediaUrl(thumbRel, undefined, bust, card.libraryId) ??
        (await resolveMediaUrl(thumbRel));
      if (thumbHref) onThumb(thumbHref);
    }
  }

  if (!originalRel) return null;
  const originalHref = buildLibraryMediaUrl(originalRel, undefined, card.dateModified, card.libraryId);
  if (originalRel === thumbRel) {
    return peekCachedMediaUrl(originalRel, undefined, card.libraryId) ?? originalHref ?? resolveMediaUrl(originalRel);
  }
  return originalHref ?? resolveMediaUrl(originalRel);
}

export async function resolveMediaUrl(rel: string): Promise<string | null> {
  if (!rel || rel === 'legacy') return null;
  const stable = rel.replace(/\\/g, '/');
  const cached = readMediaUrlCache(rel) ?? readMediaUrlCache(stable);
  if (cached) return cached;

  const local = buildLibraryMediaUrl(rel);
  if (local) {
    rememberMediaUrl(rel, local);
    return local;
  }

  if (!window.arc) return null;
  const href = await window.arc.toFileUrl(rel);
  if (href) rememberMediaUrl(rel, href);
  return href;
}

export function peekCardsSrcMap(
  cards: readonly CardRecord[],
  gridSize: GridSize = 'm',
  sect?: MediaSectionTab
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const card of cards) {
    const rel = cardThumbRel(card, gridSize);
    if (!rel) continue;
    const href =
      peekCachedMediaUrl(rel, sect, card.libraryId) ??
      buildLibraryMediaUrl(rel, sect, card.dateModified, card.libraryId);
    if (href) next[card.id] = href;
  }
  return next;
}

export async function resolveCardsSrcMap(
  cards: readonly CardRecord[],
  gridSize: GridSize = 'm',
  sect?: MediaSectionTab
): Promise<Record<string, string>> {
  const next: Record<string, string> = {};
  const pending = new Map<string, CardRecord[]>();
  for (const card of cards) {
    const rel = cardThumbRel(card, gridSize);
    if (!rel) continue;
    const cached = peekCachedMediaUrl(rel, sect, card.libraryId);
    if (cached) {
      next[card.id] = cached;
      continue;
    }
    const local = buildLibraryMediaUrl(rel, sect, card.dateModified, card.libraryId);
    if (local) {
      rememberMediaUrl(rel, local, sect, card.libraryId);
      next[card.id] = local;
      continue;
    }
    const group = pending.get(rel);
    if (group) group.push(card);
    else pending.set(rel, [card]);
  }

  if (!pending.size) return next;
  const paths = [...pending.keys()];
  const batch = window.arc?.toFileUrls ? await window.arc.toFileUrls(paths) : null;
  const fallback = batch ? null : await Promise.all(paths.map((rel) => resolveMediaUrl(rel)));
  paths.forEach((rel, index) => {
    const stable = rel.replace(/\\/g, '/');
    const href = batch ? batch[stable] ?? batch[rel] : fallback?.[index];
    if (!href) return;
    for (const card of pending.get(rel)!) {
      rememberMediaUrl(rel, href, sect, card.libraryId);
      next[card.id] = href;
    }
  });

  return next;
}

export async function mergeCardsSrcMap(
  cards: readonly CardRecord[],
  base: Record<string, string>,
  gridSize: GridSize = 'm',
  sect?: MediaSectionTab
): Promise<Record<string, string>> {
  const resolved = await resolveCardsSrcMap(cards, gridSize, sect);
  return { ...base, ...resolved };
}

let preloadGeneration = 0;
const activeDecodes = new Map<string, Promise<void>>();
const MAX_ACTIVE_DECODES = 2;

export function cancelGalleryMediaPreloads(): void {
  preloadGeneration++;
}

const MAX_PRELOADED_DETAIL_ORIGINALS = 32;
const preloadedOriginalByCardId = new Map<string, string>();
const decodedOriginalHrefs = new Set<string>();

export function peekPreloadedCardDetailOriginal(cardId: string): string | undefined {
  return preloadedOriginalByCardId.get(cardId);
}

function rememberPreloadedOriginal(cardId: string, href: string): void {
  if (preloadedOriginalByCardId.has(cardId)) {
    preloadedOriginalByCardId.delete(cardId);
  }
  preloadedOriginalByCardId.set(cardId, href);
  while (preloadedOriginalByCardId.size > MAX_PRELOADED_DETAIL_ORIGINALS) {
    const oldest = preloadedOriginalByCardId.keys().next().value;
    if (oldest === undefined) break;
    preloadedOriginalByCardId.delete(oldest);
  }
}

async function decodeImageHref(href: string, generation: number): Promise<void> {
  if (decodedOriginalHrefs.has(href)) return;
  if (typeof Image === 'undefined') return;
  const img = new Image();
  img.decoding = 'async';
  img.src = href;
  try {
    if (typeof img.decode === 'function') {
      await img.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('image decode failed'));
      });
    }
    if (generation !== preloadGeneration) return;
    decodedOriginalHrefs.add(href);
    if (decodedOriginalHrefs.size > MAX_PRELOADED_DETAIL_ORIGINALS) {
      const oldest = decodedOriginalHrefs.values().next().value;
      if (oldest) decodedOriginalHrefs.delete(oldest);
    }
  } catch {
    // Повторная попытка при следующем prefetch.
  }
}

export async function preloadCardDetailOriginals(
  cards: readonly CardRecord[],
  gridSize: GridSize,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const generation = preloadGeneration;
  const cancelled = () => signal?.aborted || generation !== preloadGeneration;
  const next: Record<string, string> = {};
  let cursor = 0;

  async function worker() {
    while (!cancelled() && cursor < cards.length) {
      const card = cards[cursor++]!;
      if (card.type !== 'image') continue;
      const href = await resolveCardDetailPreviewUrls(card, gridSize, () => undefined);
      if (cancelled()) return;
      if (!href) continue;
      while (!activeDecodes.has(href) && activeDecodes.size >= MAX_ACTIVE_DECODES) {
        await Promise.race(activeDecodes.values());
        if (cancelled()) return;
      }
      next[card.id] = href;
      rememberPreloadedOriginal(card.id, href);
      if (decodedOriginalHrefs.has(href)) continue;
      let pending = activeDecodes.get(href);
      if (!pending) {
        pending = decodeImageHref(href, generation).finally(() => activeDecodes.delete(href));
        activeDecodes.set(href, pending);
      }
      await pending;
    }
  }

  await Promise.all(Array.from({ length: Math.min(cards.length, MAX_ACTIVE_DECODES) }, worker));
  return next;
}

export function clearGalleryMediaUrlCache(): void {
  cancelGalleryMediaPreloads();
  urlByRel.clear();
  preloadedOriginalByCardId.clear();
  decodedOriginalHrefs.clear();
  cachedMediaServerOrigin = undefined;
}

/** Для тестов: сброс модуля без полного clear URL-кэша по желанию. */
export function __resetMediaServerOriginForTests(): void {
  cachedMediaServerOrigin = undefined;
}
