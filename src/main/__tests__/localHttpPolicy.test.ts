import type { IncomingMessage } from 'http';
import { describe, expect, it } from 'vitest';
import { acceptsLocalRequest } from '../localHttpPolicy';

function request(origin?: string, host = '127.0.0.1:12345', remoteAddress = '127.0.0.1') {
  return { headers: { origin, host }, url: '/', socket: { localPort: 12345, remoteAddress } } as IncomingMessage;
}

describe('loopback HTTP policy', () => {
  it.each(['import', 'media', 'mcp'] as const)('checks the peer, host and origin for %s', service => {
    expect(acceptsLocalRequest(request(), service)).toBe(true);
    expect(acceptsLocalRequest(request(undefined, 'localhost:12345'), service)).toBe(true);
    expect(acceptsLocalRequest(request(undefined, 'localhost:12346'), service)).toBe(false);
    expect(acceptsLocalRequest(request(undefined, 'example.invalid:12345'), service)).toBe(false);
    expect(acceptsLocalRequest(request(undefined, undefined, '192.0.2.1'), service)).toBe(false);
    expect(acceptsLocalRequest(request('https://example.invalid'), service)).toBe(false);
  });
  it('isolates the extension, local files and dev server', () => {
    const extension = request('chrome-extension://' + 'a'.repeat(32));
    expect(acceptsLocalRequest(extension, 'import')).toBe(true);
    expect(acceptsLocalRequest(extension, 'mcp')).toBe(false);
    expect(acceptsLocalRequest(request('null'), 'mcp')).toBe(false);
    expect(acceptsLocalRequest(request('null'), 'media')).toBe(true);
    const dev = request('http://localhost:5173');
    expect(acceptsLocalRequest(dev, 'media')).toBe(false);
    expect(acceptsLocalRequest(dev, 'media', true)).toBe(true);
  });
});
