import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fetch } from 'undici';
import sharp from 'sharp';
import type * as Ort from 'onnxruntime-node';
import { selectWdGeneralTags } from './wdTaggerCore';

const REVISION = 'fa2b83fd2d68b3d994e22fed5859d7cc99e1cdb0';
const BASE = `https://huggingface.co/SmilingWolf/wd-eva02-large-tagger-v3/resolve/${REVISION}`;
const FILES = [
  { name: 'model.onnx', size: 1260435999, sha256: '9e768793060c7939b277ccb382783e8670e8a042d29d77aa736be0c8cc898bfc' },
  { name: 'selected_tags.csv', size: 0, sha256: '298633d94d0031d2081c0893f29c82eab7f0df00b08483ba8f29d1e979441217' }
];
export const WD_MODEL_REVISION = REVISION;
export type WdModelStatus = { installed: boolean; verified: boolean; phase: 'idle' | 'downloading' | 'verifying' | 'error'; progress: number | null; error: string | null };
let verified = false;
let verifiedSignature: string | null = null;
let installState: Omit<WdModelStatus, 'installed' | 'verified'> = { phase: 'idle', progress: null, error: null };
let installPromise: Promise<string> | undefined;
let installAbort: AbortController | undefined;
let deleting = false;
function modelDir(userData: string): string { return path.join(userData, 'models', 'wd-eva02-v3'); }

export async function getWdModelStatus(userData: string): Promise<WdModelStatus> {
  const dir = modelDir(userData);
  const checks = await Promise.all(FILES.map(async file => {
    const info = await stat(path.join(dir, file.name)).catch(() => null);
    const present = Boolean(info?.isFile() && (file.size ? info.size === file.size : info.size > 0));
    return { present, signature: info ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}` : '' };
  }));
  const installed = checks.every(check => check.present);
  return { installed, verified: installed && verified && verifiedSignature === checks.map(check => check.signature).join('|'), ...installState };
}

async function hashFile(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    if (signal?.aborted) throw new Error('Загрузка отменена');
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

async function installFiles(userData: string, signal: AbortSignal): Promise<string> {
  const dir = modelDir(userData);
  await mkdir(dir, { recursive: true });
  let downloaded = 0;
  const total = FILES.reduce((n, file) => n + file.size, 0);
  for (const file of FILES) {
    if (signal.aborted) throw new Error('Загрузка отменена');
    const target = path.join(dir, file.name);
    const info = await stat(target).catch(() => null);
    installState = { phase: 'verifying', progress: null, error: null };
    if (info && (!file.size || info.size === file.size) && await hashFile(target, signal) === file.sha256) { downloaded += file.size; continue; }
    const temp = `${target}.download`;
    try {
      installState = { phase: 'downloading', progress: total ? Math.min(99, Math.floor(downloaded / total * 100)) : null, error: null };
      const response = await fetch(`${BASE}/${file.name}`, { signal });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const counter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        downloaded += chunk.length;
        installState.progress = total ? Math.min(99, Math.floor(downloaded / total * 100)) : null;
        callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as never), counter, createWriteStream(temp), { signal });
      installState = { phase: 'verifying', progress: null, error: null };
      const received = await stat(temp);
      if ((file.size && received.size !== file.size) || await hashFile(temp, signal) !== file.sha256) {
        throw new Error('Контрольная сумма файла модели не совпадает.');
      }
      if (signal.aborted) throw new Error('Загрузка отменена');
      await rm(target, { force: true });
      await rename(temp, target);
    } finally {
      await rm(temp, { force: true });
    }
  }
  return dir;
}

export function installWdModel(userData: string): Promise<string> {
  if (deleting) return Promise.reject(new Error('Модель WD удаляется.'));
  if (installPromise) return installPromise;
  const controller = new AbortController();
  installAbort = controller;
  installPromise = installFiles(userData, controller.signal).then(async dir => {
    const infos = await Promise.all(FILES.map(file => stat(path.join(dir, file.name))));
    verifiedSignature = infos.map(info => `${info.size}:${info.mtimeMs}:${info.ctimeMs}`).join('|');
    verified = true;
    installState = { phase: 'idle', progress: null, error: null };
    return dir;
  }).catch(error => {
    verified = false;
    verifiedSignature = null;
    installState = controller.signal.aborted
      ? { phase: 'idle', progress: null, error: null }
      : { phase: 'error', progress: null, error: error instanceof Error ? error.message : String(error) };
    throw error;
  }).finally(() => { installPromise = undefined; installAbort = undefined; });
  return installPromise;
}

export function cancelWdInstall(): void { installAbort?.abort(); }

type Model = { session: Ort.InferenceSession; runtime: typeof Ort; tags: Array<{ name: string; category: number }> };
let modelPromise: Promise<Model> | undefined;
let predictionTail: Promise<void> = Promise.resolve();

async function loadModel(userData: string): Promise<Model> {
  const dir = await installWdModel(userData);
  const csv = await readFile(path.join(dir, 'selected_tags.csv'), 'utf8');
  const tags = csv.trim().split(/\r?\n/).slice(1).map(line => {
    const fields = line.match(/(?:"(?:[^"]|"")*"|[^,]*)(?:,|$)/g)?.map(v => v.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"')) ?? [];
    return { name: fields[1] ?? '', category: Number(fields[2]) };
  });
  const runtime = await import('onnxruntime-node');
  const session = await runtime.InferenceSession.create(path.join(dir, 'model.onnx'), { executionProviders: ['cpu'], intraOpNumThreads: 4 });
  return { session, runtime, tags };
}

export type WdPrediction = { name: string; score: number };

/** Local general tags only; ratings and character identifiers are never exported. */
export function predictWdTags(userData: string, imagePath: string, threshold = 0.55): Promise<WdPrediction[]> {
  if (deleting) return Promise.reject(new Error('Модель WD удаляется.'));
  const task = predictionTail.then(() => predictWdTagsOnce(userData, imagePath, threshold));
  predictionTail = task.then(() => undefined, () => undefined);
  return task;
}

export async function deleteWdModel(userData: string): Promise<void> {
  if (deleting) throw new Error('Модель WD уже удаляется.');
  deleting = true;
  try {
    cancelWdInstall();
    if (installPromise) await installPromise.catch(() => undefined);
    await predictionTail;
    const model = modelPromise ? await modelPromise.catch(() => undefined) : undefined;
    modelPromise = undefined;
    await model?.session.release();
    await rm(modelDir(userData), { recursive: true, force: true });
    verified = false;
    verifiedSignature = null;
    installState = { phase: 'idle', progress: null, error: null };
  } finally { deleting = false; }
}

async function predictWdTagsOnce(userData: string, imagePath: string, threshold: number): Promise<WdPrediction[]> {
  modelPromise ??= loadModel(userData).catch(error => { modelPromise = undefined; throw error; });
  const { session, runtime, tags } = await modelPromise;
  const image = sharp(imagePath).rotate().flatten({ background: '#ffffff' });
  const { data } = await image.resize(448, 448, { fit: 'contain', background: '#ffffff', kernel: 'cubic' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const input = new Float32Array(data.length);
  for (let i = 0; i < data.length; i += 3) { input[i] = data[i + 2]; input[i + 1] = data[i + 1]; input[i + 2] = data[i]; }
  const output = await session.run({ [session.inputNames[0]]: new runtime.Tensor('float32', input, [1, 448, 448, 3]) });
  const values = output[session.outputNames[0]].data as Float32Array;
  if (values.length !== tags.length) throw new Error('Размер словаря WD Tagger не соответствует модели.');
  return selectWdGeneralTags(tags, values, threshold);
}
