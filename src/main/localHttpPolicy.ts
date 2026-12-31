import type { IncomingMessage } from 'http';

type Service = 'import' | 'mcp' | 'media';

export function acceptsLocalRequest(req: IncomingMessage, service: Service, dev = false): boolean {
  const { localPort, remoteAddress } = req.socket;
  if (!localPort || !remoteAddress || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress)) return false;
  const host = req.headers.host?.toLowerCase();
  if (host !== '127.0.0.1:' + localPort && host !== 'localhost:' + localPort) return false;
  if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) return false;

  // Native clients do not normally send Origin. Their credentials are checked separately.
  const origin = req.headers.origin;
  if (origin === undefined || origin === 'http://' + host) return true;
  if (service === 'media') {
    return origin === 'null' || origin === 'file://' || (dev && origin === 'http://localhost:5173');
  }
  return service === 'import' && /^(?:chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[a-f0-9-]{36})$/i.test(origin);
}
