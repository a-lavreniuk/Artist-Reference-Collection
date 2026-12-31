import { deleteCardFolder, ensureCardDir } from '../cardFolder';
import { expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteJsonFile } from '../atomicWrite';

it('keeps the previous file on failure and refuses linked subdirectories', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-atomic-'));
  try {
    const root = path.join(base, 'library');
    const file = path.join(root, 'Meta', 'test.json');
    await atomicWriteJsonFile(root, file, { value: 1 });
    await expect(atomicWriteJsonFile(root, file, BigInt(2))).rejects.toThrow();
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ value: 1 });
    expect(await fs.readdir(path.dirname(file))).toEqual(['test.json']);
    const outside = path.join(base, 'outside');
    await fs.mkdir(outside);
    await fs.symlink(outside, path.join(root, 'cards'), 'junction');
    await expect(atomicWriteJsonFile(root, path.join(root, 'cards', 'nested', 'card.json'), {})).rejects.toThrow();
    await expect(ensureCardDir(root, 'nested')).rejects.toThrow();
    await expect(deleteCardFolder(root, 'nested')).rejects.toThrow();
    expect(await fs.readdir(outside)).toEqual([]);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
