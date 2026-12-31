import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { ModelRole } from './types';
import { MODEL_PINS } from './modelPins';

export type FilePin = { size: number; sha256: string };
const verified = new Map<string, { key: string; result: Promise<boolean> }>();

async function fingerprint(file: string, pin: FilePin): Promise<string | null> {
  const info = await lstat(file, { bigint: true });
  if (!info.isFile() || info.size !== BigInt(pin.size)) return null;
  return [pin.sha256, info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':');
}

/** Share concurrent checks. A replacement or metadata change invalidates the cached digest. */
export async function verifyModelFile(file: string, pin: FilePin): Promise<boolean> {
  try {
    const key = await fingerprint(file, pin);
    if (!key) return false;
    const cached = verified.get(file);
    if (cached?.key === key) return cached.result;
    const result = (async () => {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      return hash.digest('hex') === pin.sha256 && (await fingerprint(file, pin)) === key;
    })().catch(() => false);
    verified.set(file, { key, result });
    const ok = await result;
    if (!ok && verified.get(file)?.result === result) verified.delete(file);
    return ok;
  } catch {
    return false;
  }
}

export function modelFiles(role: ModelRole): Readonly<Record<string, FilePin>> {
  return MODEL_PINS[role].files;
}

export async function verifyModelDir(dir: string, role: ModelRole): Promise<boolean> {
  for (const [name, pin] of Object.entries(modelFiles(role))) {
    if (!(await verifyModelFile(path.join(dir, name), pin))) return false;
  }
  return true;
}
