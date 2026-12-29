import type Database from 'better-sqlite3';

import type { AiSearchResult, ModelTier } from './types';

import { resolveSearchCutoff } from './searchStrictness';
import { queryRanking, rankQueryMatch, siglipTextScore } from './queryRanking';
import { getCardAiCaptionsByIds } from '../storage/cardAiCaption';
import { applyRatingSearchBoost } from '../shared/ratingSearchBoost';
import { getCardRatingsByIds } from '../storage/cardRatings';

import {
  cosineSimilarity,
  getSearchMetadata,
  listEmbeddingsForModel,
  type CardEmbeddingRow
} from '../storage/cardEmbeddings';

import { getLibraryDb } from '../storage/db';
import { getArtSearchText } from './artAnalysis';
import { artVectorCorrection, loadReadyArtVectors, specializedLayers } from './artVectorIndex';

type SearchCacheEntry = {
  query: string;
  modelId: string;
  strictness: number;
  tier: ModelTier;
  results: AiSearchResult[];
  expiresAt: number;
};

const searchCache = new Map<string, SearchCacheEntry>();

function cacheKey(query: string, modelId: string, strictness: number, tier: ModelTier): string {
  return `${modelId}::${tier}::${strictness}::${query.trim().toLowerCase()}`;
}

export function clearAiSearchCache(): void {
  searchCache.clear();
}

export type SearchCutoffOptions = {
  include?: (cardId: string) => boolean;
  alternate?: Float32Array;
  tier?: ModelTier;
  strictness?: number;
  topK?: number;
  minScore?: number;
  useCache?: boolean;
  cacheTtlMs?: number;
};

export function applySearchCutoff(
  allScored: AiSearchResult[],
  options: SearchCutoffOptions,
  db?: Database.Database
): AiSearchResult[] {
  const tier = options.tier ?? 'light';
  const cutoff = resolveSearchCutoff(tier, options.strictness);
  const topK = options.topK ?? cutoff.topK;
  const minScore = options.minScore ?? cutoff.minScore;

  const scoped = options.include ? allScored.filter(hit => options.include!(hit.cardId)) : allScored;
  const aboveMin = scoped.filter((item) => item.score >= minScore);
  const eligible = !aboveMin.length && cutoff.allowFallback
    ? scoped.slice(0, cutoff.fallbackCount) : aboveMin;
  // In text search stars break close matches without outweighing a confirmed angle.
  return (db ? applyRatingBoostAfterCutoff(db, eligible, 0.1) : eligible).slice(0, topK);
}

/** Рейтинг только переставляет уже прошедшие отсечку хиты; слабые совпадения не добавляются. */
export function applyRatingBoostAfterCutoff(
  db: Database.Database,
  results: AiSearchResult[],
  ratingWeight = 1
): AiSearchResult[] {
  if (results.length === 0) return results;
  const ratings = getCardRatingsByIds(
    db,
    results.map((item) => item.cardId)
  );
  return applyRatingSearchBoost(results, ratings, ratingWeight);
}

export function searchByEmbedding(
  queryVector: Float32Array,
  modelId: string,
  queryText: string,
  options?: SearchCutoffOptions
): AiSearchResult[] {
  const db = getLibraryDb();
  if (!db) return [];

  const tier = options?.tier ?? 'light';
  const strictness = options?.strictness ?? 50;
  // Light text ranking depends on mutable catalog labels and ratings.
  const useCache = tier !== 'light' && !options?.include && options?.useCache !== false;
  const cacheTtlMs = options?.cacheTtlMs ?? 30_000;

  const key = cacheKey(queryText, modelId, strictness, tier);
  if (useCache) {
    const cached = searchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.results;
    }
  }

  const rows: CardEmbeddingRow[] = listEmbeddingsForModel(db, modelId);
  const profile = queryRanking(queryText);
  const tags = getSearchMetadata(db);
  const captions = tier === 'light' ? getCardAiCaptionsByIds(db, rows.map(row => row.cardId)) : null;
  const art = tier === 'light' ? getArtSearchText(db) : null;
  const layers = tier === 'light' && profile.intent !== 'lettering' ? specializedLayers(queryText) : [];
  const artVectors = layers.length ? loadReadyArtVectors(db, modelId) : new Map();
  const allScored = rows
    .map((row) => {
      let score = cosineSimilarity(queryVector, row.vector);
      if (options?.alternate) score += 0.45 * Math.max(0, cosineSimilarity(options.alternate, row.vector) - score);
      if (tier === 'light') {
        const baseline = score;
        score = rankQueryMatch(
          profile, siglipTextScore(score), null, tags.manual.get(row.cardId) ?? [],
          captions?.get(row.cardId) ?? '', art?.get(row.cardId) ?? '',
          tags.fields.get(row.cardId), tags.automatic.get(row.cardId)
        );
        score += artVectorCorrection(queryVector, artVectors.get(row.cardId), layers, baseline);
      }
      return { cardId: row.cardId, score };
    })
    .sort((a, b) => b.score - a.score);

  const results = applySearchCutoff(allScored, { ...options, tier, strictness }, db);

  if (useCache) {
    searchCache.set(key, {
      query: queryText,
      modelId,
      strictness,
      tier,
      results,
      expiresAt: Date.now() + cacheTtlMs
    });
  }

  return results;
}

export function vectorFromNumbers(values: number[]): Float32Array {
  return Float32Array.from(values);
}
