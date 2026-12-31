import { afterEach, expect, it, vi } from 'vitest';
import { checkArc } from '../../../../browser-extension/lib/arcApi.js';

afterEach(() => vi.unstubAllGlobals());

it('keeps API credentials on the fixed loopback endpoint', async () => {
  vi.stubGlobal('chrome', { storage: { local: { get: async () => ({ arcLocalApiToken: 'test-value' }) } } });
  const request = vi.fn(async () => Response.json({ status: 'success', data: { importApiEnabled: true } }));
  vi.stubGlobal('fetch', request);
  expect((await checkArc()).ok).toBe(true);
  expect(request).toHaveBeenCalledWith('http://127.0.0.1:47896/api/v1/app/info', expect.objectContaining({
    redirect: 'error', credentials: 'omit', headers: { 'X-ARC-Local-Token': 'test-value' }
  }));
});
