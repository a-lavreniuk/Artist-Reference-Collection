import { createReadStream, createWriteStream, existsSync } from 'fs';
import { createHash } from 'crypto';
import { cp, mkdir, readdir, rename, rm, stat } from 'fs/promises';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

import {
  CUDA_CUDART_MARKER_DLL,
  githubReleaseAssetUrl,
  LLAMA_CUDA_RELEASE,
  LLAMA_CPP_RELEASE,
  LLAMA_RUNTIME_CATALOG,
  resolvePlatformAssetKey,
  serverBinaryName,
  type LlamaRuntimeVariant
} from './llamaRuntimeCatalog';
import { modelsRootDir } from './modelManager';
import { readModelManifest, writeModelManifest, type LlamaRuntimeManifestEntry } from './modelManifest';

const execFileAsync = promisify(execFile);

const cpuHashes: Record<string, string> = {
  "llama-b8466-bin-win-cpu-x64.zip": "27d133c867a8b383fe663a0c8f35dc33d9983581d2ed1d5f0eb2cc4e0d606c78",
  "llama-b8466-bin-macos-arm64.tar.gz": "5521e6731b16dd94745d59a1d8b915424deb181eafcedcee5262170afac4ab30",
  "llama-b8466-bin-macos-x64.tar.gz": "98bd2a18da5e4cc74c1db5c28db5f3779fe7dc16d53a89c94003b3e5035f7f0b"
};

async function verifyRuntimeArchive(file: string, expected: string): Promise<void> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  if (hash.digest('hex') !== expected) throw new Error('Контрольная сумма архива llama.cpp не совпадает.');
}

export function llamaRuntimeRootDir(userDataPath: string): string {
  return path.join(modelsRootDir(userDataPath), 'llama-runtime');
}

export function llamaRuntimeVariantDir(userDataPath: string, variant: LlamaRuntimeVariant): string {
  return path.join(llamaRuntimeRootDir(userDataPath), variant);
}

export function llamaServerBinaryPath(userDataPath: string, variant: LlamaRuntimeVariant): string {
  return path.join(llamaRuntimeVariantDir(userDataPath, variant), serverBinaryName());
}

function cudaGgmlBackendPath(userDataPath: string): string {
  return path.join(llamaRuntimeVariantDir(userDataPath, 'cuda'), 'ggml-cuda.dll');
}

export function cudaCudartMarkerPath(userDataPath: string): string {
  return path.join(llamaRuntimeVariantDir(userDataPath, 'cuda'), CUDA_CUDART_MARKER_DLL);
}

/** True when CUDA redistributable DLLs are present next to llama-server. */
export function hasCudaCudartLibs(userDataPath: string): boolean {
  if (process.platform !== 'win32') return true;
  return existsSync(cudaCudartMarkerPath(userDataPath));
}

async function isServerBinaryPresent(
  userDataPath: string,
  variant: LlamaRuntimeVariant
): Promise<boolean> {
  const binPath = llamaServerBinaryPath(userDataPath, variant);
  if (!existsSync(binPath)) return false;
  try {
    const s = await stat(binPath);
    return s.size > 1024;
  } catch {
    return false;
  }
}

/**
 * Fully usable runtime: server binary (+ for Windows CUDA: ggml-cuda + cudart).
 * Without cudart, ggml-cuda.dll silently fails to load and llama sees no GPU.
 */
export async function isLlamaRuntimeInstalled(
  userDataPath: string,
  variant: LlamaRuntimeVariant
): Promise<boolean> {
  if (!(await isServerBinaryPresent(userDataPath, variant))) return false;
  if (variant === 'cuda' && process.platform === 'win32') {
    if (!existsSync(cudaGgmlBackendPath(userDataPath))) return false;
    if (!hasCudaCudartLibs(userDataPath)) return false;
  }
  return true;
}

/** CUDA folder has a server binary (may still miss cudart). */
export async function hasCudaServerBinary(userDataPath: string): Promise<boolean> {
  return isServerBinaryPresent(userDataPath, 'cuda');
}

export function resolveLlamaServerBinaryFromUserData(
  userDataPath: string,
  preferCuda: boolean
): string | null {
  if (preferCuda) {
    const cudaPath = llamaServerBinaryPath(userDataPath, 'cuda');
    if (existsSync(cudaPath) && hasCudaCudartLibs(userDataPath)) return cudaPath;
  }
  const cpuPath = llamaServerBinaryPath(userDataPath, 'cpu');
  if (existsSync(cpuPath)) return cpuPath;
  return null;
}

export type LlamaRuntimeProgressBytes = { received: number; total: number };

async function downloadToFile(
  url: string,
  destPath: string,
  onProgress?: (percent: number, bytes?: LlamaRuntimeProgressBytes) => void
): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`Не удалось скачать среду vision (${res.status})`);
  }

  const total = Number(res.headers.get('content-length') || 0);
  let received = 0;
  const reader = res.body.getReader();
  const fileStream = createWriteStream(destPath);
  let lastProgressAt = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      fileStream.write(Buffer.from(value));
      if (total > 0 && onProgress) {
        const now = Date.now();
        if (now - lastProgressAt >= 200 || received >= total) {
          lastProgressAt = now;
          onProgress(Math.max(0, Math.min(100, Math.round((received / total) * 100))), { received, total });
        }
      }
    }
  } finally {
    fileStream.end();
  }

  await new Promise<void>((resolve, reject) => {
    fileStream.on('finish', () => resolve());
    fileStream.on('error', reject);
  });
}

async function extractArchive(archivePath: string, destDir: string, format: 'zip' | 'tar.gz'): Promise<void> {
  await mkdir(destDir, { recursive: true });
  if (format === 'zip') {
    if (process.platform === 'win32') {
      await execFileAsync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
        ],
        { windowsHide: true }
      );
      return;
    }
    await execFileAsync('unzip', ['-o', archivePath, '-d', destDir]);
    return;
  }

  await execFileAsync('tar', ['-xzf', archivePath, '-C', destDir]);
}

async function findServerBinary(extractedRoot: string): Promise<string | null> {
  const target = serverBinaryName();
  const stack = [extractedRoot];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === target.toLowerCase()) {
        return full;
      }
      if (entry.isDirectory()) stack.push(full);
    }
  }
  return null;
}

async function copyRuntimePayload(sourceDir: string, targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  const entries = await readdir(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    const isServer = lower === serverBinaryName().toLowerCase();
    const isNativeLib =
      lower.endsWith('.dll') || lower.endsWith('.so') || lower.endsWith('.dylib') || lower.endsWith('.metal');
    if (!isServer && !isNativeLib) continue;
    await cp(path.join(sourceDir, entry.name), path.join(targetDir, entry.name), { force: true });
  }
}

/** Copy every .dll from an extracted tree into the CUDA runtime dir (cudart zip is flat). */
async function copyDllTreeInto(targetDir: string, extractedRoot: string): Promise<number> {
  await mkdir(targetDir, { recursive: true });
  let copied = 0;
  const stack = [extractedRoot];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.dll')) continue;
      await cp(full, path.join(targetDir, entry.name), { force: true });
      copied += 1;
    }
  }
  return copied;
}

async function recordRuntimeInstall(userDataPath: string, variant: LlamaRuntimeVariant): Promise<void> {
  const manifest = await readModelManifest(userDataPath);
  const binPath = llamaServerBinaryPath(userDataPath, variant);
  const bytes = (await stat(binPath)).size;
  const entry: LlamaRuntimeManifestEntry = {
    installedAt: new Date().toISOString(),
    bytes,
    release: variant === 'cuda' ? LLAMA_CUDA_RELEASE : LLAMA_CPP_RELEASE
  };
  const prev = manifest.llamaRuntime;
  manifest.llamaRuntime = {
    // Keep top-level for older readers; truth is per-entry release.
    release: variant === 'cuda' ? LLAMA_CUDA_RELEASE : LLAMA_CPP_RELEASE,
    cpu: variant === 'cpu' ? entry : prev?.cpu,
    cuda: variant === 'cuda' ? entry : prev?.cuda
  };
  await writeModelManifest(userDataPath, manifest);
}

/** True when this variant folder matches the catalog pin (not the shared top-level release). */
export function isLlamaRuntimeReleaseCurrent(
  manifest: Awaited<ReturnType<typeof readModelManifest>>,
  variant: LlamaRuntimeVariant
): boolean {
  const entry = variant === 'cpu' ? manifest.llamaRuntime?.cpu : manifest.llamaRuntime?.cuda;
  if (entry?.release) return entry.release === (variant === 'cuda' ? LLAMA_CUDA_RELEASE : LLAMA_CPP_RELEASE);
  // Legacy manifests only stamped top-level release after *one* variant install — treat as stale
  // so the other variant (usually CUDA left on an older build) gets re-downloaded.
  return false;
}

async function ensureCudaCudartLibs(
  userDataPath: string,
  onProgress?: (percent: number, bytes?: LlamaRuntimeProgressBytes) => void,
  destination?: string
): Promise<void> {
  if (process.platform !== 'win32') return;
  const targetDir = destination ?? llamaRuntimeVariantDir(userDataPath, 'cuda');
  const hasCudart = () => existsSync(path.join(targetDir, CUDA_CUDART_MARKER_DLL));
  if (hasCudart()) {
    onProgress?.(100);
    return;
  }

  const platformKey = resolvePlatformAssetKey();
  if (!platformKey) {
    throw new Error('Среда vision не поддерживается на этой платформе.');
  }
  const cudart = LLAMA_RUNTIME_CATALOG[platformKey].cudart;
  if (!cudart) {
    throw new Error('CUDA-библиотеки недоступны для этой платформы.');
  }

  const root = llamaRuntimeRootDir(userDataPath);
  const tempDir = path.join(root, '.tmp-cudart');
  const archivePath = path.join(tempDir, cudart.archive);
  const extractDir = path.join(tempDir, 'extract');

  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });

  try {
    await downloadToFile(githubReleaseAssetUrl(cudart.archive, 'cuda'), archivePath, (p, bytes) => {
      onProgress?.(Math.max(0, Math.min(95, Math.round(p * 0.9))), bytes);
    });
    await verifyRuntimeArchive(archivePath, '8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6');
    onProgress?.(92);
    await extractArchive(archivePath, extractDir, cudart.format);
    onProgress?.(96);
    const copied = await copyDllTreeInto(targetDir, extractDir);
    if (copied < 1 || !hasCudart()) {
      throw new Error('Не удалось установить CUDA-библиотеки (cudart).');
    }
    onProgress?.(100);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function ensureLlamaRuntime(
  userDataPath: string,
  variant: LlamaRuntimeVariant,
  onProgress?: (percent: number, bytes?: LlamaRuntimeProgressBytes) => void
): Promise<void> {
  if (variant === 'cuda' && process.platform !== 'win32') {
    throw new Error('CUDA-среда vision доступна только на Windows.');
  }

  if (await isLlamaRuntimeInstalled(userDataPath, variant)) {
    const manifest = await readModelManifest(userDataPath);
    if (isLlamaRuntimeReleaseCurrent(manifest, variant)) {
      onProgress?.(100);
      return;
    }
    // Keep the installed version until its replacement has downloaded and passed validation.
  }

  // Server already present for this release, but cudart missing — only fetch redistributable.
  if (
    variant === 'cuda' &&
    (await isServerBinaryPresent(userDataPath, 'cuda')) &&
    !hasCudaCudartLibs(userDataPath)
  ) {
    const manifest = await readModelManifest(userDataPath);
    if (isLlamaRuntimeReleaseCurrent(manifest, 'cuda')) {
      await ensureCudaCudartLibs(userDataPath, onProgress);
      return;
    }
    // Unknown/legacy CUDA build: prepare a complete replacement before switching.
  }

  const platformKey = resolvePlatformAssetKey();
  if (!platformKey) {
    throw new Error('Среда vision не поддерживается на этой платформе.');
  }

  const assets = LLAMA_RUNTIME_CATALOG[platformKey];
  const asset = variant === 'cuda' ? assets.cuda : assets.cpu;
  if (!asset) {
    throw new Error('Среда vision недоступна для этой платформы.');
  }

  const root = llamaRuntimeRootDir(userDataPath);
  const tempDir = path.join(root, '.tmp-extract');
  const archivePath = path.join(tempDir, asset.archive);
  const extractDir = path.join(tempDir, 'extract');
  const targetDir = llamaRuntimeVariantDir(userDataPath, variant);
  const stagedDir = path.join(tempDir, 'ready');
  const backupDir = path.join(tempDir, 'previous');

  if (existsSync(backupDir)) throw new Error('Предыдущая версия среды сохранена в папке восстановления; автоматическая замена остановлена.');
  await rm(tempDir, { recursive: true, force: true });
  await mkdir(tempDir, { recursive: true });

  let keepRecovery = false;
  try {
    const serverProgressScale = variant === 'cuda' ? 0.55 : 1;
    await downloadToFile(githubReleaseAssetUrl(asset.archive, variant), archivePath, (p, bytes) => {
      onProgress?.(Math.max(0, Math.min(90, Math.round(p * serverProgressScale))), bytes);
    });
    if (variant === 'cpu') await verifyRuntimeArchive(archivePath, cpuHashes[asset.archive]);
    else await verifyRuntimeArchive(archivePath, '6a09cb16ca2faecd9495eb6e4f4261b31c22ee666a5740a17f18990c5e1ff39b');
    onProgress?.(variant === 'cuda' ? 52 : 90);
    await extractArchive(archivePath, extractDir, asset.format);
    onProgress?.(variant === 'cuda' ? 56 : 95);

    const serverPath = await findServerBinary(extractDir);
    if (!serverPath) {
      throw new Error('llama-server не найден в архиве.');
    }

    await mkdir(stagedDir, { recursive: true });
    await copyRuntimePayload(path.dirname(serverPath), stagedDir);

    const stagedServer = await stat(path.join(stagedDir, serverBinaryName())).catch(() => null);
    if (!stagedServer?.isFile() || stagedServer.size <= 1024) {
      throw new Error('Не удалось установить llama-server.');
    }

    if (variant === 'cuda') {
      await ensureCudaCudartLibs(userDataPath, (p, bytes) => {
        onProgress?.(56 + Math.round((p / 100) * 42), bytes);
      }, stagedDir);
    }

    if (variant === 'cuda' && process.platform === 'win32' &&
        (!existsSync(path.join(stagedDir, 'ggml-cuda.dll')) || !existsSync(path.join(stagedDir, CUDA_CUDART_MARKER_DLL)))) {
      throw new Error(
        variant === 'cuda'
          ? 'Не удалось установить CUDA-среду (llama-server + библиотеки).'
          : 'Не удалось установить llama-server.'
      );
    }

    const hadPrevious = existsSync(targetDir);
    if (hadPrevious) await rename(targetDir, backupDir);
    try {
      await rename(stagedDir, targetDir);
      await recordRuntimeInstall(userDataPath, variant);
    } catch (error) {
      await rm(targetDir, { recursive: true, force: true });
      if (hadPrevious) {
        try { await rename(backupDir, targetDir); }
        catch { keepRecovery = true; }
      }
      throw error;
    }
    onProgress?.(100);
  } finally {
    if (!keepRecovery) await rm(tempDir, { recursive: true, force: true });
  }
}

export async function deleteLlamaRuntimeIfUnused(userDataPath: string): Promise<void> {
  const { isModelInstalled } = await import('./modelManager');
  if (await isModelInstalled(userDataPath, 'caption')) return;
  if (await isModelInstalled(userDataPath, 'search-embed-2b')) return;
  if (await isModelInstalled(userDataPath, 'search-embed-8b')) return;
  if (await isModelInstalled(userDataPath, 'search-siglip2')) return;

  await rm(llamaRuntimeRootDir(userDataPath), { recursive: true, force: true });
  const manifest = await readModelManifest(userDataPath);
  delete manifest.llamaRuntime;
  await writeModelManifest(userDataPath, manifest);
}

export async function getLlamaRuntimeStatus(userDataPath: string): Promise<{
  cpuInstalled: boolean;
  cudaInstalled: boolean;
  release: string;
}> {
  const manifest = await readModelManifest(userDataPath);
  return {
    cpuInstalled: await isLlamaRuntimeInstalled(userDataPath, 'cpu'),
    cudaInstalled: await isLlamaRuntimeInstalled(userDataPath, 'cuda'),
    release: manifest.llamaRuntime?.cuda?.release ?? manifest.llamaRuntime?.cpu?.release ?? LLAMA_CPP_RELEASE
  };
}

export async function needsLlamaRuntimeReleaseUpdate(userDataPath: string): Promise<boolean> {
  const manifest = await readModelManifest(userDataPath);
  if (!manifest.llamaRuntime) return false;
  return (await isLlamaRuntimeInstalled(userDataPath, 'cpu') && !isLlamaRuntimeReleaseCurrent(manifest, 'cpu')) ||
    (await isLlamaRuntimeInstalled(userDataPath, 'cuda') && !isLlamaRuntimeReleaseCurrent(manifest, 'cuda'));
}
