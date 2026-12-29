import type { SearchModelId } from './types';

/** Bump when hybrid caption payload / indexing steps change (e.g. visible UI text merge). */
export const HYBRID_INDEX_VERSION = 3;
export const HYBRID_VISUAL_SUFFIX = '::visual';
export const HYBRID_CAPTION_SUFFIX = '::caption';

// General queries. Caption embeddings and literal text matches are separate signals.
export const HYBRID_FUSION_WEIGHTS = {
  visual: 0.35,
  caption: 0.65,
  tagsBoostMax: 0.12,
  /** Literal match of query against ai_caption (incl. on-image UI text). */
  captionTextBoostMax: 0.06
} as const;

/** Hybrid channels are keyed by the active search model id. */
export function hybridVisualModelId(baseModelId: string): string {
  return `${baseModelId}${HYBRID_VISUAL_SUFFIX}`;
}

export function hybridCaptionModelId(baseModelId: string): string {
  return `${baseModelId}${HYBRID_CAPTION_SUFFIX}`;
}

export function isHybridChannelModelId(modelId: string): boolean {
  return modelId.endsWith(HYBRID_VISUAL_SUFFIX) || modelId.endsWith(HYBRID_CAPTION_SUFFIX);
}

export function isQwenSearchModel(modelId: string): modelId is SearchModelId {
  return modelId === 'qwen3-vl-embedding-2b' || modelId === 'qwen3-vl-embedding-8b';
}
