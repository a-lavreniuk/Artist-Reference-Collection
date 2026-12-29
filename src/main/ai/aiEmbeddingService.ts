import { app } from 'electron';

import { readAppPreferences } from '../appPreferences';
import type { AiResourceSettings, SearchModelId } from './types';
import {
  embedImageInWorker,
  embedTextInWorker,
  getModelsDir,
  initAiWorker
} from './aiWorkerBridge';
import { isModelInstalled } from './modelManager';
import { generateQwenCaption } from './qwenCaption';
import { buildIndexCaptionPrompt } from './joyCaptionPrompt';
import { prepareSearchQueryRaw } from './queryPrep';
import { embedQwenImage, embedQwenText, embedQwenTexts, isQwenSearchModelId } from './qwenVlEmbedding';

async function readResources(): Promise<AiResourceSettings> {
  const prefs = await readAppPreferences();
  return {
    threads: prefs.aiThreads,
    gpuLayers: prefs.aiGpuLayers,
    maxRamMb: prefs.aiMaxRamMb
  };
}

async function ensureSiglipWorker(): Promise<string> {
  if (!(await isModelInstalled(app.getPath('userData'), 'search-siglip2'))) {
    throw new Error('Скачайте SigLIP 2 в настройках умного поиска.');
  }
  const loaded = await initAiWorker('search-siglip2', getModelsDir(), await readResources());
  return loaded.modelId;
}

export function isQwenSearchModel(modelId: string): boolean {
  return isQwenSearchModelId(modelId);
}

export async function embedSearchImage(modelId: SearchModelId, imagePath: string): Promise<number[]> {
  if (modelId === 'siglip2-base-patch16-224') {
    await ensureSiglipWorker();
    return embedImageInWorker(imagePath, modelId);
  }
  const userData = app.getPath('userData');
  const resources = await readResources();
  return embedQwenImage(userData, imagePath, resources, modelId);
}

export async function embedSearchText(
  modelId: SearchModelId,
  text: string,
  modelsDir: string
): Promise<number[]> {
  if (modelId === 'siglip2-base-patch16-224') {
    await ensureSiglipWorker();
    const prepared = prepareSearchQueryRaw(text);
    return embedTextInWorker(prepared, modelId);
  }
  const userData = app.getPath('userData');
  const resources = await readResources();
  return embedQwenText(userData, prepareSearchQueryRaw(text), resources, modelId);
}

export async function embedSearchTexts(modelId: SearchModelId, texts: string[], modelsDir: string): Promise<number[][]> {
  if (!texts.length) return [];
  if (isQwenSearchModelId(modelId)) {
    return embedQwenTexts(app.getPath('userData'), texts.map(prepareSearchQueryRaw), await readResources(), modelId);
  }
  await ensureSiglipWorker();
  const result: number[][] = [];
  for (const text of texts) result.push(await embedTextInWorker(prepareSearchQueryRaw(text), modelId));
  return result;
}

/** @deprecated Prefer embedSearchImage */
export async function embedImageForTier(
  _tier: 'light' | 'heavy',
  imagePath: string,
  modelId: string
): Promise<number[]> {
  if (isQwenSearchModelId(modelId)) {
    return embedSearchImage(modelId as SearchModelId, imagePath);
  }
  return embedSearchImage('siglip2-base-patch16-224', imagePath);
}

/** @deprecated Prefer embedSearchText */
export async function embedTextForTier(
  _tier: 'light' | 'heavy',
  text: string,
  modelId: string,
  modelsDir: string
): Promise<number[]> {
  if (isQwenSearchModelId(modelId)) {
    return embedSearchText(modelId as SearchModelId, text, modelsDir);
  }
  return embedSearchText('siglip2-base-patch16-224', text, modelsDir);
}

/**
 * Hybrid index for Qwen search + captions: visual = image embed, caption = text embed of caption (tags are resolved at search time).
 */
export async function embedHeavyHybridForIndex(
  imagePath: string,
  caption: string,
  searchModelId?: SearchModelId
): Promise<{ visual: number[]; caption: number[] }> {
  const prefs = await readAppPreferences();
  const modelId = searchModelId ?? prefs.aiSearchModelId ?? 'siglip2-base-patch16-224';
  const captionText = caption.trim();

  if (isQwenSearchModelId(modelId)) {
    const userData = app.getPath('userData');
    const resources = await readResources();
    const visual = await embedQwenImage(userData, imagePath, resources, modelId);
    const captionVector = await embedQwenText(userData, captionText, resources, modelId);
    return { visual, caption: captionVector };
  }

  const lightId = await ensureSiglipWorker();
  const visual = await embedImageInWorker(imagePath, lightId);
  const prepared = prepareSearchQueryRaw(captionText);
  const captionVector = await embedTextInWorker(prepared, lightId);
  return { visual, caption: captionVector };
}

export async function embedHeavyHybridQuery(
  query: string,
  modelsDir: string,
  searchModelId?: SearchModelId
): Promise<{ visual: number[]; caption: number[] }> {
  const prefs = await readAppPreferences();
  const modelId = searchModelId ?? prefs.aiSearchModelId ?? 'siglip2-base-patch16-224';

  if (isQwenSearchModelId(modelId)) {
    const userData = app.getPath('userData');
    const resources = await readResources();
    const vector = await embedQwenText(userData, query, resources, modelId);
    return { visual: vector, caption: vector };
  }

  const lightId = await ensureSiglipWorker();
  const prepared = prepareSearchQueryRaw(query);
  const vector = await embedTextInWorker(prepared, lightId);
  return { visual: vector, caption: vector };
}

export async function captionForHeavyIndex(
  imagePath: string,
  onStatus?: (message: string) => void
): Promise<string> {
  const userData = app.getPath('userData');
  const prefs = await readAppPreferences();
  const resources = await readResources();
  const prompt = buildIndexCaptionPrompt(prefs);
  return generateQwenCaption(userData, imagePath, resources, { onStatus }, prompt);
}
