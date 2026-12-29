/**
 * Smoke-test AI model stacks.
 * Usage: npm run verify:ai-models -- [--light-only] [--user-data <path>]
 */

import { existsSync } from 'fs';
import { createSiglipEncoders } from '../main/ai/siglip2.js';
import { MODEL_CATALOG as catalog } from '../main/ai/types.js';
import { hasModelArtifactsOnDisk } from '../main/ai/modelManager.js';
import { mkdir, stat } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const LLAMA_CPP_RELEASE = 'b8466';

const LLAMA_RUNTIME_ASSETS = [
  'llama-b8466-bin-win-cpu-x64.zip',
  'llama-b8466-bin-win-cuda-12.4-x64.zip',
  'cudart-llama-bin-win-cuda-12.4-x64.zip',
  'llama-b8466-bin-macos-arm64.tar.gz',
  'llama-b8466-bin-macos-x64.tar.gz'
];

function githubReleaseAssetUrl(archiveName) {
  return `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_RELEASE}/${archiveName}`;
}

async function verifyRuntimeAssetUrls() {
  const result = { name: 'llama-runtime-assets', ok: true, checks: [] };
  for (const asset of LLAMA_RUNTIME_ASSETS) {
    const url = githubReleaseAssetUrl(asset);
    try {
      const res = await fetch(url, { method: 'HEAD' });
      result.checks.push({ name: asset, ok: res.ok, status: res.status, url });
      if (!res.ok) result.ok = false;
    } catch (err) {
      result.checks.push({
        name: asset,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        url
      });
      result.ok = false;
    }
  }
  return result;
}

const MODEL_CATALOG = {
  light: catalog['search-siglip2'],
  medium: {
    id: catalog['search-embed-2b'].id,
    hfId: catalog['search-embed-2b'].hfId,
    stack: 'llama-embed',
    files: [
      'Qwen.Qwen3-VL-Embedding-2B.Q6_K.gguf',
      'mmproj-Qwen.Qwen3-VL-Embedding-2B.f16.gguf'
    ]
  },
  heavy: {
    id: catalog.caption.id,
    hfId: catalog.caption.hfId,
    stack: 'llama-caption',
    files: [
      'Qwen3-VL-4B-Instruct/Qwen3-VL-4B-Instruct-Q4_K_M.gguf',
      'Qwen3-VL-4B-Instruct/mmproj-F16.gguf'
    ]
  }
};

function parseArgs(argv) {
  const userDataIdx = argv.indexOf('--user-data');
  const userData =
    userDataIdx >= 0 && argv[userDataIdx + 1]
      ? path.resolve(argv[userDataIdx + 1])
      : path.join(process.env.APPDATA || '', 'ARC');
  return { userData };
}

async function isLlamaStackInstalled(userData, entry) {
  const dir = path.join(userData, 'models', 'llama');
  for (const name of entry.files ?? []) {
    const filePath = path.join(dir, name);
    if (!existsSync(filePath)) return false;
    const s = await stat(filePath);
    if (s.size <= 1024 * 1024) return false;
  }
  return (entry.files ?? []).length > 0;
}

async function loadSiglipEmbedders(hfId, modelsDir) {
  const { env } = await import('@xenova/transformers');
  env.cacheDir = path.join(modelsDir, 'transformers');
  env.allowRemoteModels = false;
  return createSiglipEncoders(hfId, {
    revision: MODEL_CATALOG.light.hfRevision, quantized: true, local_files_only: true
  });
}

async function makeTestImage(dir) {
  await mkdir(dir, { recursive: true });
  const imgPath = path.join(dir, 'verify-pixel.png');
  if (!existsSync(imgPath)) {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    await import('fs/promises').then((fs) => fs.writeFile(imgPath, png));
  }
  return imgPath;
}

async function verifyLight(modelsDir, testImagePath) {
  const entry = MODEL_CATALOG.light;
  const result = { tier: 'light', label: entry.hfId, ok: false, checks: [] };
  try {
    const embedders = await loadSiglipEmbedders(entry.hfId, modelsDir);
    const textVec = await embedders.embedText('flowers');
    const imageVec = await embedders.embedImage(testImagePath);
    result.checks.push({ name: 'text-embed', ok: textVec.length > 0, dim: textVec.length });
    result.checks.push({ name: 'image-embed', ok: imageVec.length > 0, dim: imageVec.length });
    result.ok = result.checks.every((c) => c.ok);
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  return result;
}

async function verifyLlamaStack(tier, entry, userData) {
  const result = { tier, label: entry.hfId, ok: false, checks: [] };
  const llamaDir = path.join(userData, 'models', 'llama');
  for (const name of entry.files ?? []) {
    const p = path.join(llamaDir, name);
    result.checks.push({ name: `file:${name}`, ok: existsSync(p), path: p });
  }
  try {
    const { getLlama } = await import('node-llama-cpp');
    await getLlama('lastBuild');
    result.checks.push({ name: 'node-llama-cpp', ok: true });
  } catch (err) {
    result.checks.push({
      name: 'node-llama-cpp',
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    });
  }
  result.ok = result.checks.every((c) => c.ok);
  return result;
}

async function main() {
  const { userData } = parseArgs(process.argv.slice(2));
  const modelsDir = path.join(userData, 'models');
  const cacheDir = path.join(repoRoot, '.cache', 'ai-verify');
  const testImagePath = await makeTestImage(cacheDir);

  console.log('ARC AI model verification');
  console.log('userData:', userData);
  console.log('modelsDir:', modelsDir);
  console.log('');

  const installStatus = {
    light: await hasModelArtifactsOnDisk(userData, MODEL_CATALOG.light.role),
    medium: await isLlamaStackInstalled(userData, MODEL_CATALOG.medium),
    heavy: await isLlamaStackInstalled(userData, MODEL_CATALOG.heavy)
  };
  console.log('Installed (detector):', installStatus);
  console.log('');

  if (process.argv.includes('--light-only')) {
    const result = await verifyLight(modelsDir, testImagePath);
    console.log(result);
    process.exit(result.ok ? 0 : 1);
  }

  const runtimeAssets = await verifyRuntimeAssetUrls();
  console.log('--- llama-runtime catalog ---');
  for (const c of runtimeAssets.checks) {
    console.log(c.ok ? '  OK' : '  FAIL', c.name, c.status ?? c.error ?? '');
  }
  console.log(runtimeAssets.ok ? 'RESULT: PASS' : 'RESULT: FAIL');
  console.log('');

  const results = [];
  results.push(await verifyLight(modelsDir, testImagePath));
  results.push(await verifyLlamaStack('medium', MODEL_CATALOG.medium, userData));
  results.push(await verifyLlamaStack('heavy', MODEL_CATALOG.heavy, userData));

  for (const r of results) {
    console.log(`--- ${r.tier} (${r.label}) ---`);
    if (r.error) console.log('ERROR:', r.error);
    for (const c of r.checks) console.log(c.ok ? '  OK' : '  FAIL', c.name, JSON.stringify(c));
    console.log(r.ok ? 'RESULT: PASS' : 'RESULT: FAIL');
    console.log('');
  }

  const allPass = runtimeAssets.ok && results.every((r) => r.ok);
  process.exit(allPass ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
