import { expect, it } from 'vitest';
import { safeErrorSummary, sanitizeLogText } from '../privateLog';

it.each(['"refresh_token": "private value"', 'Cookie: session=private', 'Authorization: Basic private', 'wss://private', 'C:\\Users\\private\\folder', '/home/private/image.png', 'Bearer private',
  'https://example.org/?q=private', 'X-ARC-Local-Token: private'])('redacts %s', value => {
  expect(sanitizeLogText('failed: ' + value)).not.toContain('private');
});
it('keeps diagnostic information', () => {
  expect(sanitizeLogText('offloaded 4/6 layers to GPU')).toBe('offloaded 4/6 layers to GPU');
});

it('omits request data on console errors', () => {
  const err = Object.assign(new Error('failed https://private.test'), { headers: { cookie: 'private' } });
  expect(safeErrorSummary(err)).toBe('failed [url]');
  expect(safeErrorSummary(err.headers)).toBe('[error]');
});
