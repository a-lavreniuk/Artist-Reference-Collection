import type { AiSearchResult } from './types';
import { applyRatingBoostAfterCutoff, applySearchCutoff, type SearchCutoffOptions } from './semanticSearch';
import {
  cosineSimilarity,
  listEmbeddingsForModel,
  listHybridEmbeddingsForModel
} from '../storage/cardEmbeddings';
import { siglipImageScore } from './queryRanking';
import { getLibraryDb } from '../storage/db';

/** Qwen requires the current hybrid index. SigLIP 2 stores simple rows. */
export function searchByVisualEmbedding(
  queryVector: Float32Array,
  modelId: string,
  options?: SearchCutoffOptions
): AiSearchResult[] {
  const db = getLibraryDb();
  if (!db) return [];

  const tier = options?.tier ?? 'light';
  const strictness = options?.strictness ?? 50;
  const scored = new Map<string, number>();

  if (modelId === 'siglip2-base-patch16-224') {
    for (const row of listEmbeddingsForModel(db, modelId)) {
      scored.set(row.cardId, siglipImageScore(cosineSimilarity(queryVector, row.vector)));
    }
  } else {
    for (const row of listHybridEmbeddingsForModel(db, modelId)) {
      scored.set(row.cardId, cosineSimilarity(queryVector, row.visual));
    }
  }

  const allScored = [...scored.entries()]
    .map(([cardId, score]) => ({ cardId, score }))
    .sort((a, b) => b.score - a.score);
  return applyRatingBoostAfterCutoff(db, applySearchCutoff(allScored, { ...options, tier, strictness }));
}
