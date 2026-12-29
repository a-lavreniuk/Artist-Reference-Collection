import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, open, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.mock('../aiWorkerBridge', () => ({ embedTagInWorker: vi.fn() }));
vi.mock('../wdTagger', () => ({
  getWdModelStatus: vi.fn(async () => ({ installed: true, progress: null })),
  installWdModel: vi.fn(async () => undefined)
}));

import { hasAutoTagDependencies, hasTagEncoder, installAutoTagDependencies } from '../autoTagBundle';
import { getWdModelStatus } from '../wdTagger';
import { transformersCacheDir } from '../modelManager';

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('auto-tag model bundle', () => {
  it('requires every E5 file and WD before marking the bundle ready', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'arc-tags-bundle-'));
    temporary.push(root);
    const dir = path.join(transformersCacheDir(root), 'Xenova', 'multilingual-e5-small');
    await mkdir(path.join(dir, 'onnx'), { recursive: true });
    for (const [name, size] of [
      ['config.json', 658], ['tokenizer_config.json', 443], ['tokenizer.json', 17082730],
      ['onnx/model_quantized.onnx', 118308185]
    ] as const) {
      expect(await hasTagEncoder(root)).toBe(false);
      const file = await open(path.join(dir, name), 'w');
      await file.truncate(size);
      await file.close();
    }
    expect(await hasTagEncoder(root)).toBe(true);
    expect(await hasAutoTagDependencies(root)).toBe(true);
    vi.mocked(getWdModelStatus).mockResolvedValueOnce({ installed: false, progress: null } as Awaited<ReturnType<typeof getWdModelStatus>>);
    expect(await hasAutoTagDependencies(root)).toBe(false);
  });

  it('stops before preparing E5 when installation has been cancelled', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'arc-tags-cancel-'));
    temporary.push(root);
    await expect(installAutoTagDependencies(root, () => undefined, () => true)).rejects.toThrow('Загрузка отменена');
    expect(await hasTagEncoder(root)).toBe(false);
  });
});
