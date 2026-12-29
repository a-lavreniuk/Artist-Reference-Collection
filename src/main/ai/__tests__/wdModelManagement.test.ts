import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('undici', () => ({ fetch: m.fetch }));
import { cancelWdInstall, deleteWdModel, getWdModelStatus, installWdModel } from '../wdTagger';

describe('WD model management', () => {
  it('reports download errors and allows a cancelled installation to be retried', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'arc-wd-install-'));
    try {
      expect(await getWdModelStatus(dir)).toMatchObject({ installed: false, verified: false, phase: 'idle' });
      m.fetch.mockResolvedValueOnce({ ok: false, status: 503, body: null });
      await expect(installWdModel(dir)).rejects.toThrow('503');
      expect(await getWdModelStatus(dir)).toMatchObject({ installed: false, phase: 'error' });
      m.fetch.mockImplementationOnce((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }));
      const task = installWdModel(dir);
      const handled = task.catch(error => error);
      await vi.waitFor(() => expect(m.fetch).toHaveBeenCalledTimes(2));
      expect(await getWdModelStatus(dir)).toMatchObject({ phase: 'downloading' });
      cancelWdInstall();
      await handled;
      expect(await getWdModelStatus(dir)).toMatchObject({ installed: false, phase: 'idle' });
    } finally { await deleteWdModel(dir); await rm(dir, { recursive: true, force: true }); }
  });
});
