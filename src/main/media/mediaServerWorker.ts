import { randomBytes } from 'crypto';
import { acceptsLocalRequest } from '../localHttpPolicy';
import http from 'http';
import fs from 'fs';
import path from 'path';
import {
  existingChild,
  isAllowedMediaExt,
  mimeForMediaExt,
  resolveMediaAbsFromParams
} from './arcMediaPath';
import { parseSingleByteRange } from './mediaServerRange';

type MediaSectionTab = 'gallery' | 'collections' | 'moodboard';

type StagingEntry = {
  absPath: string;
  expiresAt: number;
};

const mediaPath = '/' + randomBytes(24).toString('hex');
let libraryRoot: string | null = null;
let rootsByLibraryId = new Map<string, string>();
let activeTab: MediaSectionTab | null = 'gallery';
let mediaGeneration = 0;
const stagingByToken = new Map<string, StagingEntry>();

function isSectionAllowed(sect: string | null): boolean {
  if (!sect) return true;
  if (sect !== 'gallery' && sect !== 'collections' && sect !== 'moodboard') return true;
  return activeTab === sect;
}

function reject(res: http.ServerResponse, code: number, headers?: http.OutgoingHttpHeaders): void {
  res.writeHead(code, headers);
  res.end();
}

function mediaResponseHeaders(
  ext: string,
  extra: http.OutgoingHttpHeaders = {}
): http.OutgoingHttpHeaders {
  return {
    'Content-Type': mimeForMediaExt(ext),
    'Cache-Control': 'private, max-age=86400',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    ...extra
  };
}

function pruneExpiredStaging(now = Date.now()): void {
  for (const [token, entry] of stagingByToken) {
    if (entry.expiresAt <= now) stagingByToken.delete(token);
  }
}

function pipeReadStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  abs: string,
  start: number,
  end: number
): void {
  const stream = fs.createReadStream(abs, { start, end });
  const stop = () => {
    stream.destroy();
  };
  req.on('close', stop);
  res.on('close', stop);
  stream.on('error', () => {
    if (!res.headersSent) reject(res, 500);
    else res.destroy();
  });
  stream.pipe(res);
}

function sendFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  abs: string,
  ext: string,
  fileSize: number
): void {
  const baseHeaders = mediaResponseHeaders(ext);
  const range = parseSingleByteRange(req.headers.range, fileSize);

  if (range === 'unsatisfiable') {
    reject(res, 416, {
      ...baseHeaders,
      'Content-Range': `bytes */${fileSize}`
    });
    return;
  }

  if (range) {
    const chunkSize = range.end - range.start + 1;
    const headers = mediaResponseHeaders(ext, {
      'Content-Length': chunkSize,
      'Content-Range': `bytes ${range.start}-${range.end}/${fileSize}`
    });
    res.writeHead(206, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    pipeReadStream(req, res, abs, range.start, range.end);
    return;
  }

  const headers = mediaResponseHeaders(ext, {
    'Content-Length': fileSize
  });
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  pipeReadStream(req, res, abs, 0, fileSize - 1);
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (!acceptsLocalRequest(req, 'media', process.argv.includes('--arc-dev-media'))) {
    reject(res, 403);
    return;
  }
  if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
  res.setHeader('Vary', 'Origin');
  pruneExpiredStaging();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    reject(res, 405);
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    reject(res, 400);
    return;
  }

  // External clients receive only an expiring single-file staging token.
  if (parsed.pathname !== mediaPath + '/' && !(parsed.pathname === '/' && parsed.searchParams.get('stg'))) {
    reject(res, 404);
    return;
  }
  const sect = parsed.searchParams.get('sect');
  const genAtStart = mediaGeneration;
  if (!isSectionAllowed(sect)) {
    reject(res, 204);
    return;
  }

  let abs = resolveMediaAbsFromParams(
    libraryRoot,
    parsed.searchParams.get('rel'),
    parsed.searchParams.get('stg'),
    stagingByToken,
    {
      libraryId: parsed.searchParams.get('lib'),
      rootsByLibraryId
    }
  );
  if (abs && !parsed.searchParams.get('stg')) {
    const id = parsed.searchParams.get('lib')?.trim();
    const root = id ? rootsByLibraryId.get(id) : libraryRoot;
    abs = root ? await existingChild(root, abs) : null;
  } else if (abs) {
    // Tokens are issued for canonical paths. Reject a changed destination.
    const current = await fs.promises.realpath(abs).catch(() => null);
    if (current !== abs) abs = null;
  }
  if (!abs) {
    reject(res, 404);
    return;
  }

  const ext = path.extname(abs);
  if (!isAllowedMediaExt(ext)) {
    reject(res, 403);
    return;
  }

  if (genAtStart !== mediaGeneration || !isSectionAllowed(sect)) {
    reject(res, 204);
    return;
  }

  fs.stat(abs, (err, st) => {
    if (err || !st.isFile() || genAtStart !== mediaGeneration || !isSectionAllowed(sect)) {
      reject(res, err ? 404 : 204);
      return;
    }

    sendFile(req, res, abs, ext, st.size);
  });
}

const server = http.createServer(handleRequest);

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const origin = `http://127.0.0.1:${port}${mediaPath}`;
  process.parentPort.postMessage({ type: 'ready', origin });
});

process.parentPort.on('message', (event: { data: unknown }) => {
  const msg = event.data as
    | { type: 'init'; libraryRoot: string | null }
    | { type: 'library-root'; libraryRoot: string | null }
    | { type: 'library-roots'; roots: Record<string, string> }
    | { type: 'active-tab'; tab: MediaSectionTab | null; generation: number }
    | { type: 'staging-register'; token: string; absPath: string; expiresAt: number };

  if (!msg || typeof msg !== 'object' || !('type' in msg)) return;

  if (msg.type === 'staging-register') {
    pruneExpiredStaging();
    if (typeof msg.token === 'string' && typeof msg.absPath === 'string' && typeof msg.expiresAt === 'number') {
      stagingByToken.set(msg.token, { absPath: msg.absPath, expiresAt: msg.expiresAt });
    }
    return;
  }

  if (msg.type === 'library-roots') {
    const next = new Map<string, string>();
    if (msg.roots && typeof msg.roots === 'object') {
      for (const [id, root] of Object.entries(msg.roots)) {
        if (typeof root === 'string' && root.trim()) next.set(id, root);
      }
    }
    rootsByLibraryId = next;
    return;
  }

  if (msg.type === 'init' || msg.type === 'library-root') {
    libraryRoot = msg.libraryRoot;
    return;
  }

  if (msg.type === 'active-tab') {
    if (activeTab !== msg.tab) {
      mediaGeneration += 1;
    }
    activeTab = msg.tab;
    if (typeof msg.generation === 'number') {
      mediaGeneration = Math.max(mediaGeneration, msg.generation);
    }
  }
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
