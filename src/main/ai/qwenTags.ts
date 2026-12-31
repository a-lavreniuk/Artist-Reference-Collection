import path from 'path';
import { statSync } from 'fs';
import { verifyModelDir } from './modelIntegrity';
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
  return verifyModelDir(path.dirname(files.weights), 'caption');
}
