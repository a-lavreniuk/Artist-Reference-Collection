import crypto from 'crypto';
import { mkdir, lstat, rename, unlink, writeFile } from 'fs/promises';
import path from 'path';

// Trust the chosen root, but never create children through a junction.
export async function ensureLibraryDirectory(root: string, dir: string): Promise<void> {
  const relative = path.relative(root, dir);
  if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw Error('Invalid library directory');
  await mkdir(root, { recursive: true });
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      await mkdir(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid library directory');
    }
  }
}

/** Атомарная запись JSON; уникальный tmp-файл на каждый вызов (без гонок при параллельных IPC). */
export async function atomicWriteJsonFile(root: string, dest: string, data: unknown, indent = 2): Promise<void> {
  await ensureLibraryDirectory(root, path.dirname(dest));
  const tmp = `${dest}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data, null, indent), { mode: 0o600, flag: 'wx', flush: true });
    await rename(tmp, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
    try {
      await unlink(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}
