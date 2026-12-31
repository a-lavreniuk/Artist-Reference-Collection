import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { MODEL_CATALOG, MODEL_ROLES, SIGLIP_FILES } from '../types';
import { modelFiles, verifyModelFile } from '../modelIntegrity';

it('rejects equal-sized replacements after a successful check', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'arc-check-'));
  const file = path.join(dir, 'model');
  const pin = { size: 4, sha256: createHash('sha256').update('good').digest('hex') };
  try {
    expect(await verifyModelFile(file, pin)).toBe(false);
    await writeFile(file, 'good');
    expect(await verifyModelFile(file, pin)).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    await writeFile(file, 'oops');
    expect(await verifyModelFile(file, pin)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(MODEL_ROLES)('pins every file and revision for %s', role => {
  const entry = MODEL_CATALOG[role];
  expect(entry.hfRevision).toMatch(/^[a-f0-9]{40}$/);
  const names = entry.files?.map(file => file.name) ?? Object.keys(SIGLIP_FILES);
  expect(Object.keys(modelFiles(role)).sort()).toEqual(names.sort());
  for (const pin of Object.values(modelFiles(role))) expect(pin.sha256).toMatch(/^[a-f0-9]{64}$/);
});
