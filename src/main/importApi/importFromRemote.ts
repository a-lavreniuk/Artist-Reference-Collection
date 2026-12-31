import crypto from 'crypto';
import { withHlsRelay } from './hlsRelay';
import { publicFetch } from './publicDownload';
import { open, unlink } from 'fs/promises';
import os from 'os';
import path from 'path';

import { assembleHlsToMp4, isVideoExt } from '../ffmpeg';
import { MAX_IMPORT_IMAGE_BYTES, MAX_IMPORT_VIDEO_BYTES } from './constants';
import type { ImportMediaKind } from './importMediaKind';
import { resolveImportMaxBytes } from './importMediaKind';

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif']);

const HLS_CONTENT_TYPES = new Set(['application/vnd.apple.mpegurl', 'application/x-mpegurl']);

const DOWNLOAD_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const DOWNLOAD_RETRY_ATTEMPTS = 3;

/** HLS-плейлист определяем по расширению `.m3u8` или по Content-Type. */
export function isHlsUrl(url: string, contentType?: string | null): boolean {
  try {
    if (new URL(url).pathname.toLowerCase().endsWith('.m3u8')) return true;
  } catch {
    /* ignore */
  }
  const ct = contentType?.split(';')[0]?.trim().toLowerCase();
  return ct ? HLS_CONTENT_TYPES.has(ct) : false;
}

function buildDownloadHeaders(url: string): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': DOWNLOAD_USER_AGENT,
    Accept: '*/*',
    'Accept-Language': 'en-US,en;q=0.9,ru;q=0.8'
  };

  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      host === 'pinimg.com' ||
      host.endsWith('.pinimg.com') ||
      host === 'pinterest.com' ||
      host.endsWith('.pinterest.com')
    ) {
      headers.Referer = 'https://www.pinterest.com/';
    }
  } catch {
    /* ignore */
  }

  return headers;
}

function errorCause(err: Error): unknown {
  // TS lib < ES2022 не знает Error.cause; в runtime поле есть.
  return (err as Error & { cause?: unknown }).cause;
}

export function isRetryableDownloadError(err: unknown): boolean {
  const parts: string[] = [];
  if (err instanceof Error) {
    parts.push(err.message);
    const cause = errorCause(err);
    if (cause instanceof Error) parts.push(cause.message);
    else if (cause != null) parts.push(String(cause));
  } else {
    parts.push(String(err));
  }
  return /fetch failed|timeout|econnreset|econnrefused|enotfound|enetunreach|epipe|socket|und_err|network/i.test(
    parts.join(' ')
  );
}

async function fetchWithRetry(url: string, attempts = DOWNLOAD_RETRY_ATTEMPTS) {
  let lastErr: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await publicFetch(url, buildDownloadHeaders, AbortSignal.timeout(12 * 60_000));
    } catch (err) {
      lastErr = err;
      if (!isRetryableDownloadError(err) || attempt === attempts - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function downloadHlsToTempFile(
  url: string,
  maxBytes: number
): Promise<{ tempPath: string; cleanup: () => Promise<void> }> {
  const tempPath = path.join(os.tmpdir(), `arc-ext-import-${crypto.randomUUID()}.mp4`);
  const cleanup = async () => {
    try {
      await unlink(tempPath);
    } catch {
      /* ignore */
    }
  };
  try {
    await withHlsRelay(url, maxBytes, buildDownloadHeaders, local => assembleHlsToMp4(local, tempPath, maxBytes));
  } catch (e) {
    await cleanup();
    throw e;
  }
  return { tempPath, cleanup };
}

function extFromContentType(contentType: string | null): string | null {
  if (!contentType) return null;
  const ct = contentType.split(';')[0]?.trim().toLowerCase();
  const map: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/bmp': '.bmp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/quicktime': '.mov',
    'video/x-m4v': '.m4v'
  };
  return map[ct] ?? null;
}

function extFromUrl(url: string): string | null {
  try {
    const p = new URL(url).pathname;
    const ext = path.extname(p).toLowerCase();
    if (!ext) return null;
    if (IMAGE_EXT.has(ext) || isVideoExt(ext)) return ext;
    return null;
  } catch {
    return null;
  }
}

function isAllowedExt(ext: string): boolean {
  const e = ext.toLowerCase();
  return IMAGE_EXT.has(e) || isVideoExt(e);
}

export function matchesMediaHeader(ext: string, header: Buffer): boolean {
  const starts = (hex: string) => header.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'));
  const fourCC = (offset: number) => header.toString('latin1', offset, offset + 4);
  switch (ext) {
    case '.jpg': case '.jpeg': return starts('ffd8ff');
    case '.png': return starts('89504e470d0a1a0a');
    case '.gif': return fourCC(0) === 'GIF8';
    case '.bmp': return starts('424d');
    case '.webp': return fourCC(0) === 'RIFF' && fourCC(8) === 'WEBP';
    case '.avi': return fourCC(0) === 'RIFF' && fourCC(8) === 'AVI ';
    case '.webm': case '.mkv': return starts('1a45dfa3');
    case '.mp4': case '.mov': case '.m4v': case '.3gp':
      return ['ftyp', 'wide', 'free', 'moov', 'mdat', 'skip', 'styp'].includes(fourCC(4)) ||
        (ext === '.m4v' && starts('000001'));
    case '.ogv': return fourCC(0) === 'OggS';
    case '.wmv': return starts('3026b2758e66cf11');
    case '.ts': case '.mts': return header[0] === 0x47 || header[4] === 0x47;
    case '.flv': return starts('464c56');
    case '.mpeg': case '.mpg': case '.m2v': case '.vob': return starts('000001');
    case '.rmvb': return fourCC(0) === '.RMF';
    case '.swf': return ['FWS', 'CWS', 'ZWS'].includes(fourCC(0).slice(0, 3));
    default: return false;
  }
}

function exceedsLimit(total: number, maxBytes: number): boolean {
  return Number.isFinite(maxBytes) && total > maxBytes;
}

export async function downloadUrlToTempFile(
  url: string,
  maxBytes?: number,
  mediaKind?: ImportMediaKind | null
): Promise<{ tempPath: string; cleanup: () => Promise<void> }> {
  const limit = maxBytes ?? resolveImportMaxBytes(url, mediaKind);

  if (isHlsUrl(url)) {
    const hlsLimit = Number.isFinite(limit) ? limit : MAX_IMPORT_VIDEO_BYTES;
    return downloadHlsToTempFile(url, hlsLimit);
  }

  const res = await fetchWithRetry(url);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Download failed: HTTP ${res.status}`);
  }

  const mime = res.headers.get('content-type');
  if (isHlsUrl(res.url, mime)) {
    await res.body?.cancel();
    return downloadHlsToTempFile(res.url, limit);
  }
  const contentLength = res.headers.get('content-length');
  if (contentLength && exceedsLimit(Number(contentLength), limit)) {
    await res.body?.cancel();
    throw new Error('File too large');
  }
  const ext = extFromContentType(mime) ?? extFromUrl(res.url) ?? extFromUrl(url);
  if (!ext || !isAllowedExt(ext) || /^(text\/|application\/(json|xml|xhtml))/i.test(mime ?? '')) {
    await res.body?.cancel();
    throw new Error('Unsupported media type');
  }
  if (!res.body) throw new Error('Empty download');
  const tempPath = path.join(os.tmpdir(), 'arc-ext-import-' + crypto.randomUUID() + ext);
  const cleanup = async () => {
    try {
      await unlink(tempPath);
    } catch {
      /* ignore */
    }
  };

  const file = await open(tempPath, 'wx+', 0o600);
  try {
    let total = 0;
    try {
      for await (const chunk of res.body) {
        total += chunk.byteLength;
        if (exceedsLimit(total, limit)) throw new Error('File too large');
        await file.writeFile(chunk);
      }
      if (!total) throw new Error('Empty download');
      const header = Buffer.alloc(32);
      await file.read(header, 0, header.length, 0);
      if (!matchesMediaHeader(ext, header)) throw new Error('Media content does not match file type');
    } finally {
      await file.close();
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  return { tempPath, cleanup };
}

export { MAX_IMPORT_IMAGE_BYTES, MAX_IMPORT_VIDEO_BYTES };
