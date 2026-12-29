import { queryRanking } from './queryRanking';
import { beginSearchActivity } from './searchActivity';
import { app } from 'electron';

import { readAppPreferences } from '../appPreferences';
import { embedSearchText, embedHeavyHybridQuery, isQwenSearchModel } from '../ai/aiEmbeddingService';
import {
  resolveImageAbsPath,
  getActiveAiModelId,
  getActiveSearchModelId,
  setActiveSearchModel
} from '../ai/indexer';
import { getModelsDir, initAiWorker } from '../ai/aiWorkerBridge';
import { isModelInstalled, sanitizeSearchModelId } from '../ai/modelManager';
import { rerankImages } from './reranker';
import { searchHybridHeavy } from '../ai/hybridSearch';
import { searchByEmbedding, vectorFromNumbers } from '../ai/semanticSearch';
import type { AiSearchResult, SearchModelId } from '../ai/types';
import { readLibraryRootFromDisk } from '../libraryRootConfig';
import { openLibraryDb } from '../storage/db';
import {
  countEmbeddingsForModel,
  countHybridEmbeddingsForModel
} from '../storage/cardEmbeddings';
import { ensureLibraryReady } from '../storage/libraryStorage';

function usesFusion(modelId: SearchModelId): boolean {
  return isQwenSearchModel(modelId);
}

export async function runAiSearch(
  query: string,
  include: (cardId: string) => boolean = () => true
): Promise<AiSearchResult[]> {
  const finishSearch = beginSearchActivity();
  try {
  const prefs = await readAppPreferences();
  if (!prefs.aiSearchEnabled && !prefs.aiSemanticSearchEnabled) {
    throw new Error('AI Semantic Search выключен в настройках');
  }

  const userData = app.getPath('userData');
  const modelId = sanitizeSearchModelId(prefs.aiSearchModelId ?? getActiveSearchModelId());
  if (!(await isModelInstalled(userData, modelId))) {
    throw new Error('Модель не установлена. Скачайте модель в Настройки → Умный поиск.');
  }

  const modelsDir = getModelsDir();
  const resources = {
    threads: prefs.aiThreads,
    gpuLayers: prefs.aiGpuLayers,
    maxRamMb: prefs.aiMaxRamMb
  };

  if (modelId === 'siglip2-base-patch16-224') {
    if (getActiveSearchModelId() !== modelId || !getActiveAiModelId()) {
      const loaded = await initAiWorker('search-siglip2', modelsDir, resources);
      setActiveSearchModel(loaded.modelId as SearchModelId);
    }
  } else {
    setActiveSearchModel(modelId);
  }

  const root = await readLibraryRootFromDisk();
  if (!root) return [];
  await ensureLibraryReady(root);
  const db = openLibraryDb(root);

  const profile = queryRanking(query);
  const fusion = usesFusion(modelId);
  const indexed = fusion
    ? countHybridEmbeddingsForModel(db, modelId)
    : countEmbeddingsForModel(db, modelId);
  if (indexed === 0) {
    throw new Error('Библиотека ещё не проиндексирована. Дождитесь завершения индексации.');
  }

  const relational = /(?:^|\s)(?:между|позади|перед|слева|справа|держит|рядом|behind|between|holding|beside|near|left|right)(?:\s|$)/i.test(query);
  if (fusion) {
    const queryVectors = await embedHeavyHybridQuery(query, modelsDir, modelId);
    const alternate = profile.english
      ? await embedHeavyHybridQuery(profile.english, modelsDir, modelId) : null;
    const hits = searchHybridHeavy(
      modelId,
      {
        visual: vectorFromNumbers(queryVectors.visual),
        caption: vectorFromNumbers(queryVectors.caption)
      },
      query,
      {
        alternate: alternate ? vectorFromNumbers(alternate.visual) : undefined,
        tier: 'heavy',
        include, strictness: prefs.aiSearchStrictness
      }
    );
    // Switching from embeddings to the vision judge requires loading another GGUF.
    if (hits.length < 2 || !relational || profile.intent === 'lettering') return hits;
    return await rerankImages(userData, query, hits, id => resolveImageAbsPath(root, id, db), resources);
  }

  const vector = await embedSearchText(modelId, query, modelsDir);
  const alternate = profile.english
    ? vectorFromNumbers(await embedSearchText(modelId, profile.english, modelsDir)) : undefined;
  const hits = searchByEmbedding(vectorFromNumbers(vector), modelId, query, {
    alternate,
    tier: isQwenSearchModel(modelId) ? 'heavy' : 'light',
    include, strictness: prefs.aiSearchStrictness
  });
  if (hits.length < 2 || !relational || profile.intent === 'lettering') return hits;
  return await rerankImages(userData, query, hits, id => resolveImageAbsPath(root, id, db), resources);
  } finally {
    finishSearch();
  }
}
