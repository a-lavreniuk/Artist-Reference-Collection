import { verifyModelFile } from './modelIntegrity';
import { rm } from 'fs/promises';
import path from 'path';
import { downloadCheckedFile } from './downloadGguf';
import { llamaModelsDir } from './modelManager';
import { logAiIndexer } from './aiIndexerLog';
import { scoreImageViaServer } from './llamaCppBridge';
import { rerankHead } from './rerankerCore';
import type { AiResourceSettings, AiSearchResult } from './types';

const repo = 'mradermacher/Qwen3-VL-Reranker-2B-GGUF';
const revision = 'd80d1e37a08985dffa6062986619c73d02015bed';
const files = [
  { name: 'Qwen3-VL-Reranker-2B.Q4_K_M.gguf', size: 1107410784, sha256: 'e4c2472ca5a85b815ecbcb1f74acd7e8930951f738c4e9d501153b6b4315d642' },
  { name: 'Qwen3-VL-Reranker-2B.mmproj-f16.gguf', size: 819395232, sha256: 'd38b7ae347fc3e51726bfb9cba1b04885f1f005a4087d8070933e46509db5a6e' }
];

async function ready(dir: string, file: typeof files[number]): Promise<boolean> {
  return verifyModelFile(path.join(dir, file.name), file);
}

export async function hasReranker(userData: string): Promise<boolean> {
  return (await Promise.all(files.map(file => ready(llamaModelsDir(userData), file)))).every(Boolean);
}

export async function deleteReranker(userData: string): Promise<void> {
  const dir = llamaModelsDir(userData);
  await Promise.all(files.flatMap(file => [file.name, file.name + '.part']).map(name => rm(path.join(dir, name), { force: true })));
}

export async function installReranker(userData: string, onProgress?: (percent: number) => void): Promise<void> {
  const dir = llamaModelsDir(userData);
  for (const [index, file] of files.entries()) {
    if (await ready(dir, file)) { onProgress?.(Math.round((index + 1) / files.length * 100)); continue; }
    await downloadCheckedFile(dir, repo, file.name, revision, file, info => onProgress?.(Math.round((index + info.percent / 100) / files.length * 100)));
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
