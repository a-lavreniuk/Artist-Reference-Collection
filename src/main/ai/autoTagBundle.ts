import path from 'node:path';
import { rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { embedTagInWorker } from './aiWorkerBridge';
import { getWdModelStatus, installWdModel } from './wdTagger';
import { transformersCacheDir } from './modelManager';
import { downloadHfFile } from './downloadGguf';

const E5_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const E5_FILES = [
  { name: 'config.json', size: 658, hash: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1' },
  { name: 'tokenizer_config.json', size: 443, hash: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b' },
  { name: 'tokenizer.json', size: 17082730, hash: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39' },
  { name: 'onnx/model_quantized.onnx', size: 118308185, hash: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193' }
] as const;

async function fileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export async function hasTagEncoder(userData: string): Promise<boolean> {
  const dir = path.join(transformersCacheDir(userData), 'Xenova', 'multilingual-e5-small');
  return (await Promise.all(E5_FILES.map(async file => {
    const info = await stat(path.join(dir, file.name)).catch(() => null);
    return Boolean(info?.isFile() && info.size === file.size);
  }))).every(Boolean);
}

export async function deleteTagEncoder(userData: string): Promise<void> {
  await rm(path.join(transformersCacheDir(userData), 'Xenova', 'multilingual-e5-small'), { recursive: true, force: true });
}

export async function hasAutoTagDependencies(userData: string): Promise<boolean> {
  const [wd, e5] = await Promise.all([getWdModelStatus(userData), hasTagEncoder(userData)]);
  return wd.installed && e5;
}

/** Prepare both additional models as one user-visible installation. */
export async function installAutoTagDependencies(userData: string, onProgress: (part: 'wd' | 'e5', percent: number | null) => void, isCancelled: () => boolean = () => false): Promise<void> {
  const timer = setInterval(() => {
    void getWdModelStatus(userData).then(s => onProgress('wd', s.progress)).catch(() => undefined);
  }, 250);
  try { await installWdModel(userData); } finally { clearInterval(timer); }
  if (isCancelled()) throw new Error('Загрузка отменена');
  onProgress('wd', 100);
  const dir = path.join(transformersCacheDir(userData), 'Xenova', 'multilingual-e5-small');
  const total = E5_FILES.reduce((sum, file) => sum + file.size, 0);
  let completed = 0;
  for (const file of E5_FILES) {
    if (isCancelled()) throw new Error('Загрузка отменена');
    const target = path.join(dir, file.name);
    const info = await stat(target).catch(() => null);
    if (!(info?.isFile() && info.size === file.size && await fileDigest(target) === file.hash)) {
      // Discard only a complete but invalid file; partial downloads remain resumable.
      if (info && info.size >= file.size) await rm(target, { force: true });
      await downloadHfFile(path.dirname(target), 'Xenova/multilingual-e5-small', path.basename(target), E5_REVISION,
        progress => onProgress('e5', Math.round((completed + file.size * progress.percent / 100) / total * 100)), 0, 100, file.name);
      if ((await stat(target)).size !== file.size || await fileDigest(target) !== file.hash) throw new Error(`Повреждён файл модели сопоставления: ${file.name}`);
    }
    completed += file.size;
    onProgress('e5', Math.round(completed / total * 100));
  }
  if (isCancelled()) throw new Error('Загрузка отменена');
  await embedTagInWorker('проверка');
  if (!(await hasTagEncoder(userData))) throw new Error('Файлы модели сопоставления меток не установлены.');
  onProgress('e5', 100);
}
