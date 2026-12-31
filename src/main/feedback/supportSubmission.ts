import sharp from 'sharp';
import { fetch, FormData, File } from 'undici';
import type { DiagnosticJournal } from './diagnosticJournal';

export const SUPPORT_SUBMISSION_URL = 'https://arcapp.ru/api/submit-ticket.php';
// Set only after the deployed endpoint and its ARC_SUPPORT_POLICY_VERSION are verified together.
export const SUPPORT_POLICY_VERSION: string = '2026-12-02';
export type SupportImage = { name: string; bytes: Uint8Array };
export type SupportRequest = {
  email: string; impact: 'idea' | 'minor';
  subject: string; body: string; images: SupportImage[]; privacyConsent: boolean;
  diagnostics: DiagnosticJournal | null;
};

function imageType(bytes: Uint8Array): string | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function submitSupportRequest(request: SupportRequest, version: string, policy: string, send = fetch): Promise<void> {
  if (!policy || !request.privacyConsent || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.email.trim())
      || request.email.length > 254
      || !['idea', 'minor'].includes(request.impact) || !request.subject.trim() || Array.from(request.subject.trim()).length > 255
      || !request.body.trim() || Array.from(request.body.trim()).length > 20000 || !Array.isArray(request.images) || request.images.length > 5) throw new Error('invalid_request');
  const form = new FormData();
  const fields: Record<string, string> = { email: request.email.trim(), impact: request.impact,
    subject: request.subject.trim(), body: request.body.trim(), arc_version: version, policy_version: policy, privacy_consent: '1',
    diagnostics_consent: request.diagnostics ? '1' : '0' };
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  let total = 0;
  let uploaded = 0;
  let index = 0;
  for (const image of request.images) {
    if (!image || typeof image.name !== 'string' || !(image.bytes instanceof Uint8Array)) throw new Error('invalid_image');
    const type = imageType(image.bytes);
    total += image.bytes.byteLength;
    if (!type || image.bytes.byteLength > 5 * 1024 * 1024 || total > 15 * 1024 * 1024) throw new Error('invalid_image');
    // Only the visible image belongs in a ticket. Drop original filenames, EXIF, GPS and comments.
    const clean = await sharp(image.bytes, { limitInputPixels: 50_000_000 })
      .timeout({ seconds: 15 }).rotate().toBuffer().catch(() => { throw new Error('invalid_image'); });
    uploaded += clean.length;
    if (imageType(clean) !== type || clean.length > 5 * 1024 * 1024 || uploaded > 15 * 1024 * 1024) throw new Error('invalid_image');
    form.append('images[]', new File([new Uint8Array(clean)], 'image-' + (++index) + '.' + type.slice(6), { type }));
  }
  if (request.diagnostics) {
    const encoded = JSON.stringify(request.diagnostics);
    if (Buffer.byteLength(encoded) > 16384) throw new Error('invalid_diagnostics');
    form.set('diagnostics', encoded);
  }
  const response = await send(SUPPORT_SUBMISSION_URL, { method: 'POST', headers: { 'X-ARC-Client': 'arc-support-v1' }, body: form, signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (response.status !== 202) throw new Error(response.status === 429 ? 'rate_limited' : 'submission_failed');
  const result = await response.json() as { accepted?: unknown };
  if (result?.accepted !== true) throw new Error('submission_failed');
}
