import { clipboard } from 'electron';
import sharp from 'sharp';
import { lstat, mkdir, open, unlink } from 'fs/promises';
import { randomUUID } from 'crypto';
import path from 'path';

import { clipboardImportTempDir, isClipboardImportTempPath } from './clipboardImportPaths';
import {
  parseCfHdrop,
  parseClipboardUriList,
  parseFileNameW,
  uniqueAbsPaths
} from './clipboardOsFiles';

export { clipboardImportTempDir, isClipboardImportTempPath };

const createdFiles = new Set<string>();
const MAX_PATHS = 4096;
const MAX_FORMAT_BYTES = 2 * 1024 * 1024;

async function readFormat(item: Electron.ClipboardItem, format: string): Promise<Buffer | null> {
  const raw = 'electron application/osclipboard;format="' + format + '"';
  const type = item.types.find(t => t.toLowerCase() === format.toLowerCase() || t.toLowerCase() === raw.toLowerCase());
  if (!type) return null;
  try {
    const data = await item.getType(type);
    const limit = format === 'image/png' ? 100 * 1024 * 1024 : MAX_FORMAT_BYTES;
    if (!('arrayBuffer' in data) || data.size > limit) return null;
    const bytes = await data.arrayBuffer();
    return bytes.byteLength <= limit ? Buffer.from(bytes) : null;
  } catch {
    return null;
  }
}

async function existingFiles(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const abs of uniqueAbsPaths(paths)) {
    try {
      if (!(await lstat(abs)).isFile()) continue;
      out.push(abs);
    } catch {
      /* ignore unreadable paths */
    }
  }
  return out;
}

/**
 * File paths copied in Explorer / Finder / file manager.
 * Chromium paste DataTransfer usually does not expose these — only drag-and-drop does.
 */
export async function readClipboardOsFilePaths(): Promise<string[]> {
  const collected: string[] = [];
  const items = await clipboard.read();
  if (items.length > MAX_PATHS) return [];
  for (const item of items) {
    const paths: string[] = [];
    if (process.platform === 'win32') {
      const hdrop = await readFormat(item, 'CF_HDROP');
      if (hdrop) paths.push(...parseCfHdrop(hdrop));
      if (!paths.length) {
        const name = await readFormat(item, 'FileNameW');
        const file = name && parseFileNameW(name);
        if (file) paths.push(file);
      }
    }
    for (const format of ['text/uri-list', 'public.file-url']) {
      if (paths.length) break;
      const data = await readFormat(item, format);
      if (data) paths.push(...parseClipboardUriList(data.toString('utf8')));
    }
    if (collected.length + paths.length > MAX_PATHS) return [];
    collected.push(...paths);
  }
  return existingFiles(collected);
}

export async function writeClipboardImageTemp(): Promise<{ ok: true; path: string } | { ok: false }> {
  const item = (await clipboard.read()).find(entry => entry.types.includes('image/png'));
  const png = item && await readFormat(item, 'image/png');
  if (!png?.length) return { ok: false };
  const meta = await sharp(png, { limitInputPixels: 100_000_000 }).metadata().catch(() => null);
  if (meta?.format !== 'png') return { ok: false };
  const dir = clipboardImportTempDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) return { ok: false };
  const filePath = path.join(dir, `arc-paste-${randomUUID()}.png`);
  const file = await open(filePath, 'wx', 0o600);
  createdFiles.add(filePath);
  try {
    try {
      await file.writeFile(png);
    } finally {
      await file.close();
    }
  } catch (error) {
    await deleteClipboardImportTemp(filePath);
    throw error;
  }
  return { ok: true, path: filePath };
}

export async function deleteClipboardImportTemp(absPath: string): Promise<{ ok: true } | { ok: false }> {
  if (!isClipboardImportTempPath(absPath)) return { ok: false };
  const resolved = path.resolve(absPath.trim());
  if (!createdFiles.has(resolved)) return { ok: false };
  try {
    if (!(await lstat(clipboardImportTempDir())).isDirectory()) return { ok: false };
    await unlink(resolved);
    createdFiles.delete(resolved);
    return { ok: true };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
    if (code === 'ENOENT') { createdFiles.delete(resolved); return { ok: true }; }
    return { ok: false };
  }
}

export async function cleanupClipboardImports(): Promise<void> {
  await Promise.all([...createdFiles].map(deleteClipboardImportTemp));
}
