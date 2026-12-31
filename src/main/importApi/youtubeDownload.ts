import { trackMediaProcess, stopMediaProcess } from '../mediaProcesses';
import { verifyModelFile, type FilePin } from '../ai/modelIntegrity';
import { spawn } from 'child_process';
import crypto from 'crypto';
import { createWriteStream } from 'fs';
import { mkdir, mkdtemp, rm, stat, unlink } from 'fs/promises';
import os from 'os';
import path from 'path';
import { pipeline } from 'stream/promises';

import { resolveFfmpegExecutable } from '../ffmpeg';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be'
]);

function ytdlpBinaryName(): string {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  return 'yt-dlp';
}

const ytVersion = '2026.12.12';
const ytPins: Record<string, FilePin> = {
  "yt-dlp.exe": {
    "size": 23676803,
    "sha256": "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6"
  },
  "yt-dlp_macos": {
    "size": 37929376,
    "sha256": "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619"
  },
  "yt-dlp": {
    "size": 3080686,
    "sha256": "64dc23fcd1838b1c085d20b4e60c63add7d8847f93348f58f28dc91ddf9a07cf"
  }
};

function ytdlpCacheDir(): string {
  return path.join(os.homedir(), '.arc', 'bin');
}

export function resolveYtdlpExecutable(): string {
  const fromEnv = process.env.YTDLP_BIN || process.env.ARC_YTDLP_PATH;
  if (typeof fromEnv === 'string' && fromEnv.trim()) {
    return path.resolve(fromEnv.trim());
  }
  return path.join(ytdlpCacheDir(), ytVersion, ytdlpBinaryName());
}

export function isYoutubeUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port) return false;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) return true;
    if (!YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase()) && !host.endsWith('.youtube.com')) {
      return false;
    }
    const p = parsed.pathname;
    return (
      p.startsWith('/watch') ||
      p.startsWith('/shorts/') ||
      p.startsWith('/embed/') ||
      p.startsWith('/live/')
    );
  } catch {
    return false;
  }
}

async function ensureYtdlpExecutable(): Promise<string> {
  const binPath = resolveYtdlpExecutable();
  const custom = process.env.YTDLP_BIN || process.env.ARC_YTDLP_PATH;
  if (custom?.trim()) {
    if (!(await stat(binPath)).isFile()) throw new Error('Configured yt-dlp is not a file');
    return binPath;
  }
  const asset = process.platform === 'darwin' ? 'yt-dlp_macos' : ytdlpBinaryName();
  const pin = ytPins[asset];
  if (await verifyModelFile(binPath, pin)) return binPath;
  await mkdir(path.dirname(binPath), { recursive: true });
  const url = 'https://github.com/yt-dlp/yt-dlp/releases/download/' + ytVersion + '/' + asset;
  const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!res.ok) {
    throw new Error(`Failed to download yt-dlp: HTTP ${res.status}`);
  }
  if (!res.body) {
    throw new Error('Failed to download yt-dlp: empty response');
  }

  const tmpPath = binPath + '.' + crypto.randomUUID() + '.download';
  try {
    let bytes = 0;
    await pipeline(res.body as unknown as NodeJS.ReadableStream, async function* (source) {
      for await (const chunk of source) {
        bytes += (chunk as Buffer).length;
        if (bytes > pin.size) throw new Error('Unexpected yt-dlp size');
        yield chunk as Buffer;
      }
    }, createWriteStream(tmpPath, { flags: 'wx', mode: 0o700 }));
    if (!(await verifyModelFile(tmpPath, pin))) throw new Error('yt-dlp SHA-256 mismatch');
    const { rename } = await import('fs/promises');
    await rename(tmpPath, binPath);
    return binPath;
  } finally {
    await unlink(tmpPath).catch(() => {});
  }
}

function runProcess(
  file: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true });
    trackMediaProcess(child);
    child.stdin.end();
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      stopMediaProcess(child);
      reject(new Error('yt-dlp timed out'));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-16384);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-16384);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const detail = stderr.trim() || stdout.trim();
      reject(new Error(detail || `yt-dlp exited with code ${code}`));
    });
  });
}

export async function downloadYoutubeToTempFile(
  watchUrl: string,
  maxBytes: number
): Promise<{ tempPath: string; cleanup: () => Promise<void> }> {
  if (!isYoutubeUrl(watchUrl)) {
    throw new Error('Not a YouTube URL');
  }

  const ytdlp = await ensureYtdlpExecutable();
  const ffmpeg = resolveFfmpegExecutable();
  const jobDir = await mkdtemp(path.join(os.tmpdir(), 'arc-youtube-'));
  const tempPath = path.join(jobDir, 'video.mp4');
  const cleanup = async () => {
    await rm(jobDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  };

  const args = [
    '--ignore-config',
    '--no-progress',
    watchUrl,
    '-f',
    'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best',
    '--merge-output-format',
    'mp4',
    '--ffmpeg-location',
    ffmpeg,
    '--no-playlist',
    '--no-warnings',
    '--max-filesize',
    `${Math.floor(maxBytes / (1024 * 1024))}M`,
    '-o',
    tempPath
  ];

  try {
    await runProcess(ytdlp, args, 15 * 60 * 1000);
    const info = await stat(tempPath);
    if (!info.isFile() || !info.size) throw new Error('Empty download');
    if (info.size > maxBytes) throw new Error('File too large');
  } catch (err) {
    await cleanup();
    const message = err instanceof Error ? err.message : 'YouTube download failed';
    if (/private|sign in|login|members.only/i.test(message)) {
      throw new Error('Video is private or requires sign-in');
    }
    if (/unavailable|removed|not available|geo|country/i.test(message)) {
      throw new Error('Video is unavailable');
    }
    throw new Error(message);
  }

  return { tempPath, cleanup };
}
