import type { AiSearchResult } from './types';
import { queryRanking, rankQueryMatch } from './queryRanking';
import { applySearchCutoff, type SearchCutoffOptions } from './semanticSearch';
import {
  cosineSimilarity,
  getSearchMetadata,
  listHybridEmbeddingsForModel
} from '../storage/cardEmbeddings';
import { getCardAiCaptionsByIds } from '../storage/cardAiCaption';
import { getLibraryDb } from '../storage/db';
import { getArtSearchText } from './artAnalysis';
import { artVectorCorrection, loadReadyArtVectors, specializedLayers } from './artVectorIndex';

export type HybridQueryVectors = {
  visual: Float32Array;
  caption: Float32Array;
};

export function searchHybridHeavy(
  baseModelId: string,
  queryVectors: HybridQueryVectors,
  queryText: string,
  options?: SearchCutoffOptions
): AiSearchResult[] {
  const db = getLibraryDb();
  if (!db) return [];

  const tier = options?.tier ?? 'heavy';
  const strictness = options?.strictness ?? 50;
  const profile = queryRanking(queryText);
  const tags = getSearchMetadata(db);
  const art = getArtSearchText(db);
  const layers = profile.intent === 'lettering' ? [] : specializedLayers(queryText);
  const artVectors = layers.length ? loadReadyArtVectors(db, baseModelId) : new Map();

  const hybridRows = listHybridEmbeddingsForModel(db, baseModelId);
  const captionByCardId = getCardAiCaptionsByIds(db, hybridRows.map((row) => row.cardId));

  const scored = new Map<string, number>();

  for (const row of hybridRows) {
    const visualScore = cosineSimilarity(queryVectors.visual, row.visual);
    const captionScore = cosineSimilarity(queryVectors.caption, row.caption);
    const score = rankQueryMatch(
      profile, visualScore, captionScore, tags.manual.get(row.cardId) ?? [],
      captionByCardId.get(row.cardId) ?? '', art.get(row.cardId) ?? '',
      tags.fields.get(row.cardId), tags.automatic.get(row.cardId)
    );
    const alt = options?.alternate;
    const alternateScore = alt
      ? profile.visual * cosineSimilarity(alt, row.visual) + profile.caption * cosineSimilarity(alt, row.caption)
      : 0;
    const original = profile.visual * visualScore + profile.caption * captionScore;
    const correction = artVectorCorrection(queryVectors.visual, artVectors.get(row.cardId), layers, original);
    scored.set(row.cardId, (alt ? score + 0.45 * Math.max(0, alternateScore - original) : score) + correction);
  }

  const allScored = [...scored.entries()]
    .map(([cardId, score]) => ({ cardId, score }))
    .sort((a, b) => b.score - a.score);

  return applySearchCutoff(allScored, { ...options, tier, strictness }, db);
}
