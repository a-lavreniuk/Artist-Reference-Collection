import path from 'path';
import { statSync } from 'fs';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { llamaModelsDir } from './modelManager';

/** Local Q4_K_M release paired with its own F16 vision projector. */
export function resolveQwenTags(userData: string) {
  const dir = path.join(llamaModelsDir(userData), 'Qwen3-VL-4B-Instruct');
  const weights = path.join(dir, 'Qwen3-VL-4B-Instruct-Q4_K_M.gguf');
  const projector = path.join(dir, 'mmproj-F16.gguf');
  try {
    if (statSync(weights).size === 2497282336 && statSync(projector).size === 836180640) {
      return { weights, projector };
    }
  } catch {
    // The local model is optional.
  }
  return null;
}

export async function verifyQwenTags(userData: string): Promise<boolean> {
  const files = resolveQwenTags(userData);
  if (!files) return false;
  const checks = [
    [files.weights, 'd4dcd426bfba75752a312b266b80fec8136fbaca13c62d93b7ac41fa67f0492b'],
    [files.projector, '1b9f4e92f0fbda14d7d7b58baed86039b8a980fe503d9d6a9393f25c0028f1fc']
  ];
  for (const [file, expected] of checks) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file!)) hash.update(chunk as Buffer);
    if (hash.digest('hex') !== expected) return false;
  }
  return true;
}
