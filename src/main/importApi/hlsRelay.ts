import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { acceptsLocalRequest } from '../localHttpPolicy';
import { publicFetch } from './publicDownload';

type Kind = 'playlist' | 'segment' | 'key';
type Source = { url: string; kind: Kind };

// Only generated loopback URLs reach FFmpeg, including variant playlists, maps and keys.
export function rewritePlaylist(raw: string, resolve: (uri: string, kind: Kind) => string): string {
  if (!raw.trimStart().startsWith('#EXTM3U') || raw.includes('\0')) throw new Error('Invalid HLS');
  let variant = false;
  return raw.split(/\r?\n/).map(line => {
    const value = line.trim();
    if (!value) return '';
    if (!value.startsWith('#')) {
      const result = resolve(value, variant ? 'playlist' : 'segment');
      variant = false;
      return result;
    }
    if (value.startsWith('#EXT-X-STREAM-INF:')) variant = true;
    if (!value.includes('URI')) return value;
    const kind = /^#EXT-X-(MEDIA|I-FRAME-STREAM-INF):/.test(value) ? 'playlist'
      : /^#EXT-X-(SESSION-)?KEY:/.test(value) ? 'key' : 'segment';
    if (/\bURI\s*=/i.test(value.replace(/\bURI="[^"]+"/g, ''))) throw new Error('Invalid HLS reference');
    return value.replace(/\bURI="([^"]+)"/g, (_, uri) => 'URI="' + resolve(uri, kind) + '"');
  }).join('\n');
}

export async function withHlsRelay(
  initial: string, maxBytes: number, headers: (url: string) => Record<string, string>,
  consume: (localUrl: string) => Promise<void>
): Promise<void> {
  const sources = new Map<string, Source>();
  const stop = new AbortController();
  let remaining = maxBytes;
  let origin = '';
  function register(url: string, kind: Kind) {
    if (sources.size >= 20000) throw new Error('Too many HLS references');
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    const suffix = kind === 'playlist' ? '.m3u8' : kind === 'key' ? '.key'
      : ['.aac', '.mp4', '.m4s', '.ts', '.mp3', '.vtt', '.m4a'].includes(ext) ? ext : '.ts';
    const route = '/' + randomUUID() + suffix;
    sources.set(route, { url, kind });
    return origin + route;
  }
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const source = sources.get(req.url ?? '');
    if (!source || req.method !== 'GET' || req.headers.origin || !acceptsLocalRequest(req, 'media')) {
      res.writeHead(403).end();
      return;
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const range = source.kind !== 'playlist' && req.headers.range;
    const signal = AbortSignal.any([controller.signal, stop.signal, AbortSignal.timeout(60000)]);
    const upstream = await publicFetch(source.url, url => {
      const out = headers(url);
      if (range && /^bytes=\d+-\d*$/.test(range)) out.Range = range;
      return out;
    }, signal);
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      throw new Error('HLS download failed');
    }
    const playlist = source.kind === 'playlist';
    const parts: Buffer[] = [];
    let bytes = 0;
    if (!playlist) {
      res.statusCode = upstream.status;
      for (const key of ['content-type', 'content-range', 'accept-ranges', 'content-length']) {
        const value = upstream.headers.get(key);
        if (value && !upstream.headers.has('content-encoding')) res.setHeader(key, value);
      }
    }
    for await (const chunk of upstream.body) {
      remaining -= chunk.length;
      bytes += chunk.length;
      if (remaining < 0 || (playlist && bytes > 2 * 1024 * 1024)) throw new Error('HLS size limit');
      if (playlist) parts.push(Buffer.from(chunk));
      else if (!res.write(chunk)) await once(res, 'drain', { signal });
    }
    if (playlist) {
      const text = rewritePlaylist(Buffer.concat(parts).toString('utf8'),
        (uri, kind) => register(new URL(uri, upstream.url).href, kind));
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(text);
    } else res.end();
  }
  let failed = false;
  const server = createServer((req, res) => {
    void serve(req, res).catch(() => {
      if (res.destroyed) return;
      failed = true;
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('HLS unavailable');
    origin = 'http://127.0.0.1:' + address.port;
    await consume(register(initial, 'playlist'));
    if (failed || remaining < 0) throw new Error('Incomplete HLS download');
  } finally {
    stop.abort();
    server.close();
    server.closeAllConnections();
  }
}
