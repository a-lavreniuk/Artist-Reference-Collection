import { rm, stat } from 'fs/promises';
import path from 'path';
import { downloadHfFile } from './downloadGguf';
import { llamaModelsDir } from './modelManager';
import { logAiIndexer } from './aiIndexerLog';
import { scoreImageViaServer } from './llamaCppBridge';
import { rerankHead } from './rerankerCore';
import type { AiResourceSettings, AiSearchResult } from './types';

const repo = 'mradermacher/Qwen3-VL-Reranker-2B-GGUF';
const revision = 'd80d1e37a08985dffa6062986619c73d02015bed';
const files = [
  { name: 'Qwen3-VL-Reranker-2B.Q4_K_M.gguf', size: 1107410784 },
  { name: 'Qwen3-VL-Reranker-2B.mmproj-f16.gguf', size: 819395232 }
];

async function ready(dir: string, file: typeof files[number]): Promise<boolean> {
  const info = await stat(path.join(dir, file.name)).catch(() => null);
  return info?.size === file.size;
}

export async function hasReranker(userData: string): Promise<boolean> {
  return (await Promise.all(files.map(file => ready(llamaModelsDir(userData), file)))).every(Boolean);
}

export async function deleteReranker(userData: string): Promise<void> {
  const dir = llamaModelsDir(userData);
  await Promise.all(files.map(file => rm(path.join(dir, file.name), { force: true })));
}

export async function installReranker(userData: string, onProgress?: (percent: number) => void): Promise<void> {
  const dir = llamaModelsDir(userData);
  for (const [index, file] of files.entries()) {
    if (await ready(dir, file)) { onProgress?.(Math.round((index + 1) / files.length * 100)); continue; }
    await downloadHfFile(dir, repo, file.name, revision, info => onProgress?.(Math.round((index + info.percent / 100) / files.length * 100)));
    if (!(await ready(dir, file))) throw new Error('Неполная загрузка ' + file.name);
  }
}

export async function rerankImages(
  userData: string, query: string, hits: AiSearchResult[],
  resolveImage: (cardId: string) => string | null, resources: AiResourceSettings
): Promise<AiSearchResult[]> {
  const [weights, projector] = files.map(file => path.join(llamaModelsDir(userData), file.name));
  try {
    if (!(await hasReranker(userData))) return hits;
    return await rerankHead(hits, async cardId => {
      const image = resolveImage(cardId);
      if (!image) throw new Error('Нет изображения для оценки');
      return scoreImageViaServer(userData, weights, projector, image, resources, query);
    }, 8);
  } catch (error) {
    logAiIndexer('Reranker: сохранён исходный порядок', { error: String(error) });
    return hits;
  }
}
