import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { submitSupportRequest, SUPPORT_SUBMISSION_URL, type SupportRequest } from '../supportSubmission';

const request = (): SupportRequest => ({ email: 'test@example.com', impact: 'minor', subject: 'Test', body: 'Details', images: [], privacyConsent: true, diagnostics: null });
const accepted = () => Promise.resolve({ status: 202, json: async () => ({ accepted: true }) });

describe('support submission contract', () => {
  it('sends only consented fields and no diagnostics without consent', async () => {
    const send = vi.fn(accepted);
    await submitSupportRequest(request(), '0.1.19', 'test-policy', send as never);
    const [url, options] = send.mock.calls[0] as unknown as [string, { body: FormData; headers: Record<string, string> }];
    expect(url).toBe(SUPPORT_SUBMISSION_URL);
    expect(options.headers['X-ARC-Client']).toBe('arc-support-v1');
    expect(options.body.has('category')).toBe(false);
    expect(options.body.get('diagnostics_consent')).toBe('0');
    expect(options.body.has('diagnostics')).toBe(false);
    expect(options.body.getAll('images[]')).toHaveLength(0);
  });
  it('includes an image and the exact diagnostic snapshot when provided', async () => {
    const input = request();
    input.images = [{ name: 'test.png', bytes: await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).withMetadata().png().toBuffer() }];
    input.diagnostics = { v: 1, events: [{ code: 'app_started', level: 'info', at: 123 }] };
    const send = vi.fn(accepted);
    await submitSupportRequest(input, '0.1.19', 'test-policy', send as never);
    const options = (send.mock.calls[0] as unknown as [string, { body: FormData }])[1];
    const uploaded = options.body.get('images[]') as File;
    expect(uploaded.name).toBe('image-1.png');
    expect((await sharp(Buffer.from(await uploaded.arrayBuffer())).metadata()).exif).toBeUndefined();
    expect(options.body.get('diagnostics')).toBe(JSON.stringify(input.diagnostics));
  });
  it('rejects missing consent, unconfigured policy, invalid images and server errors', async () => {
    const send = vi.fn(accepted);
    await expect(submitSupportRequest({ ...request(), privacyConsent: false }, '1', 'policy', send as never)).rejects.toThrow();
    await expect(submitSupportRequest(request(), '1', '', send as never)).rejects.toThrow();
    await expect(submitSupportRequest({ ...request(), images: [{ name: 'bad.png', bytes: new Uint8Array([1]) }] }, '1', 'policy', send as never)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    await expect(submitSupportRequest(request(), '1', 'policy', vi.fn(async () => ({ status: 503 })) as never)).rejects.toThrow('submission_failed');
  });
});
