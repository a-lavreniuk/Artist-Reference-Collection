import type { LibraryScope, ListCardsParams } from './types';

export const MAX_LIST_CARDS_SYNC_LIMIT = 500;

export function sanitizeListCardsParams(params: unknown, maxLimit = MAX_LIST_CARDS_SYNC_LIMIT): ListCardsParams {
  const p = params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
  const offset = typeof p.offset === 'number' && p.offset >= 0 ? Math.floor(p.offset) : 0;
  const rawLimit = typeof p.limit === 'number' && p.limit > 0 ? Math.floor(p.limit) : 50;
  const limit = Math.min(rawLimit, maxLimit);
  const libraryScope: LibraryScope =
    p.libraryScope === 'untagged' || p.libraryScope === 'trash' ? p.libraryScope : 'all';
  return {
    offset,
    limit,
    libraryScope,
    selectedTagIds: Array.isArray(p.selectedTagIds)
      ? p.selectedTagIds.filter((x): x is string => typeof x === 'string')
      : undefined,
    cardIdExact: typeof p.cardIdExact === 'string' ? p.cardIdExact : null,
    collectionId: typeof p.collectionId === 'string' ? p.collectionId : null,
    moodboardCardIds: Array.isArray(p.moodboardCardIds)
      ? p.moodboardCardIds.filter((x): x is string => typeof x === 'string')
      : null,
    advancedFilters:
      p.advancedFilters && typeof p.advancedFilters === 'object'
        ? (p.advancedFilters as ListCardsParams['advancedFilters'])
        : undefined,
    sort:
      p.sort && typeof p.sort === 'object' ? (p.sort as ListCardsParams['sort']) : undefined
  };
}
