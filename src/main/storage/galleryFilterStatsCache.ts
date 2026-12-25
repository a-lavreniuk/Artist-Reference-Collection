import type { LibraryScope } from './types';
import type { GalleryFilterStats } from './galleryFilterStats';

const entries = new Map<string, GalleryFilterStats>();
const MAX_ENTRIES = 8;
let cachedRoot: string | null = null;
let revision = 0;

export function filterStatsRevision(): number {
  return revision;
}

export function buildGalleryFilterStatsCacheKey(opts: {
  libraryScope?: LibraryScope;
  selectedTagIds?: string[];
  cardIdExact?: string | null;
  collectionId?: string | null;
  moodboardCardIds?: string[] | null;
}): string {
  const tagIds = [...(opts.selectedTagIds ?? [])].sort().join('\u0001');
  // null/undefined = library feed (no moodboard filter); [] = empty moodboard scope.
  const moodboardIds =
    opts.moodboardCardIds == null
      ? ''
      : `mb:${[...opts.moodboardCardIds].sort().join('\u0001')}`;
  return [
    opts.libraryScope ?? 'all',
    tagIds,
    opts.cardIdExact?.trim() ?? '',
    opts.collectionId?.trim() ?? '',
    moodboardIds
  ].join('|');
}

export function getCachedGalleryFilterStats(
  root: string,
  cacheKey: string
): GalleryFilterStats | null {
  if (cachedRoot !== root) return null;
  const stats = entries.get(cacheKey);
  if (!stats) return null;
  entries.delete(cacheKey);
  entries.set(cacheKey, stats);
  return stats;
}

export function setCachedGalleryFilterStats(
  root: string,
  cacheKey: string,
  stats: GalleryFilterStats,
  startedAtRevision: number
): void {
  if (startedAtRevision !== revision) return;
  if (cachedRoot !== root) entries.clear();
  cachedRoot = root;
  entries.delete(cacheKey);
  entries.set(cacheKey, stats);
  if (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
}

export function invalidateGalleryFilterStatsCache(): void {
  revision++;
  cachedRoot = null;
  entries.clear();
}
