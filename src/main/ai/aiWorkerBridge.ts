import { app, utilityProcess, type UtilityProcess } from 'electron';
import path from 'path';

import type { AiResourceSettings, ModelRole, WorkerRequest, WorkerResponse } from './types';
import { logAiIndexer } from './aiIndexerLog';

type PendingRequest = {
  resolve: (value: WorkerResponse) => void;
  reject: (err: Error) => void;
  filter?: (msg: WorkerResponse) => boolean;
};

let worker: UtilityProcess | null = null;
let requestSeq = 0;
const pending = new Map<number, PendingRequest>();
let restartAttempts = 0;
const MAX_PENDING_REQUESTS = 256;
const MAX_RESTARTS = 3;
/** When true, exit handler must not respawn (user/settings shutdown). */
let intentionalShutdown = false;

function workerScriptPath(): string {
  return path.join(__dirname, 'aiWorkerProcess.js');
}

function rejectAllPending(message: string): void {
  for (const [, req] of pending) {
    req.reject(new Error(message));
  }
  pending.clear();
}

function spawnWorker(): UtilityProcess {
  intentionalShutdown = false;
  const child = utilityProcess.fork(workerScriptPath(), [], {
    serviceName: 'arc-ai-worker',
    stdio: 'pipe'
  });

  const startedAt = Date.now();
  child.on('exit', (code) => {
    if (worker !== child) return;
    worker = null;
    rejectAllPending(`AI worker завершился (код ${code ?? 'unknown'})`);
    if (intentionalShutdown) {
      intentionalShutdown = false;
      return;
    }
    if (Date.now() - startedAt >= 60_000) restartAttempts = 0;
    if (restartAttempts < MAX_RESTARTS) {
      restartAttempts += 1;
      worker = spawnWorker();
    }
  });

  child.stdout?.on('data', (chunk) => {
    const text = String(chunk).trim();
    if (!text) return;
    logAiIndexer('ai-worker', { line: text.slice(0, 500) });
  });

  child.stderr?.on('data', (chunk) => {
    const text = String(chunk).trim();
    if (!text) return;
    logAiIndexer('ai-worker stderr', { line: text.slice(0, 500) });
  });

  child.on('message', (msg: WorkerResponse) => {
    if (worker !== child) return;
    for (const [id, req] of [...pending.entries()]) {
      if (req.filter && !req.filter(msg)) continue;
      pending.delete(id);
      req.resolve(msg);
      break;
    }
  });

  return child;
}

export function ensureAiWorker(): UtilityProcess {
  if (!worker) {
    restartAttempts = 0;
    worker = spawnWorker();
  }
  return worker;
}

export function shutdownAiWorker(): void {
  intentionalShutdown = true;
  restartAttempts = MAX_RESTARTS;
  if (worker) {
    try {
      worker.kill();
    } catch {
      /* ignore */
    }
  }
  worker = null;
  rejectAllPending('AI worker остановлен');
}

function sendRequest(msg: WorkerRequest, filter?: (response: WorkerResponse) => boolean): Promise<WorkerResponse> {
  if (pending.size >= MAX_PENDING_REQUESTS) return Promise.reject(new Error('AI worker занят. Повторите запрос позже.'));
  const child = ensureAiWorker();
  const id = ++requestSeq;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('AI worker timeout'));
    }, msg.type === 'embed-tag' ? 600_000 : 120_000);

    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
      filter
    });

    try {
      child.postMessage(msg);
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

export async function pingAiWorker(): Promise<boolean> {
  try {
    const res = await sendRequest({ type: 'ping' }, (m) => m.type === 'pong');
    return res.type === 'pong';
  } catch {
    return false;
  }
}

export async function initAiWorker(
  role: ModelRole,
  modelsDir: string,
  resources: AiResourceSettings
): Promise<{ modelId: string; role: ModelRole }> {
  const res = await sendRequest(
    { type: 'init', role, modelsDir, resources },
    (m) => m.type === 'ready' || m.type === 'error'
  );
  if (res.type === 'error') {
    throw new Error(res.message);
  }
  if (res.type !== 'ready') {
    throw new Error('AI worker: unexpected response');
  }
  return { modelId: res.modelId, role: res.role };
}

export async function downloadModelInWorker(
  role: ModelRole,
  modelsDir: string,
  resources: AiResourceSettings,
  onProgress?: (info: number | { percent: number; bytesReceived?: number; bytesTotal?: number }) => void
): Promise<{ modelId: string }> {
  const child = ensureAiWorker();

  return new Promise((resolve, reject) => {
    const onMessage = (msg: WorkerResponse) => {
      if (msg.type === 'download-progress' && msg.role === role) {
        onProgress?.({
          percent: msg.percent,
          bytesReceived: msg.bytesReceived,
          bytesTotal: msg.bytesTotal
        });
      }
      if (msg.type === 'download-complete' && msg.role === role) {
        child.off('exit', onExit);
        child.off('message', onMessage);
        resolve({ modelId: msg.modelId });
      }
      if (msg.type === 'download-error' && msg.role === role) {
        child.off('exit', onExit);
        child.off('message', onMessage);
        reject(new Error(msg.message));
      }
      if (msg.type === 'error') {
        child.off('exit', onExit);
        child.off('message', onMessage);
        reject(new Error(msg.message));
      }
    };

    const onExit = () => {
      child.off('exit', onExit);
      child.off('message', onMessage);
      reject(new Error('AI worker завершился'));
    };
    child.once('exit', onExit);
    child.on('message', onMessage);
    try {
      child.postMessage({ type: 'download-model', role, modelsDir, resources } satisfies WorkerRequest);
    } catch {
      onExit();
    }
  });
}

export function cancelModelDownloadInWorker(): void {
  worker?.postMessage({ type: 'cancel-download' } satisfies WorkerRequest);
}

export function pauseModelDownloadInWorker(): void {
  worker?.postMessage({ type: 'pause-download' } satisfies WorkerRequest);
}

export function resumeModelDownloadInWorker(): void {
  worker?.postMessage({ type: 'resume-download' } satisfies WorkerRequest);
}

export async function embedImageInWorker(imagePath: string, modelId: string): Promise<number[]> {
  const res = await sendRequest(
    { type: 'embed-image', imagePath, modelId },
    (m) => (m.type === 'embedding' && m.requestType === 'embed-image') || m.type === 'error'
  );
  if (res.type === 'error') throw new Error(res.message);
  if (res.type !== 'embedding') throw new Error('AI worker: unexpected embedding response');
  return res.vector;
}

export async function embedTagInWorker(text: string): Promise<number[]> {
  const id = ++requestSeq;
  const res = await sendRequest(
    { type: 'embed-tag', id, text, modelsDir: getModelsDir() },
    (m) => (m.type === 'tag-vector' || m.type === 'tag-error') && m.id === id
  );
  if (res.type === 'tag-error') throw new Error(res.message);
  if (res.type !== 'tag-vector') throw new Error('Invalid E5 response');
  return res.vector;
}

export async function embedTextInWorker(text: string, modelId: string): Promise<number[]> {
  const res = await sendRequest(
    { type: 'embed-text', text, modelId },
    (m) => (m.type === 'embedding' && m.requestType === 'embed-text') || m.type === 'error'
  );
  if (res.type === 'error') throw new Error(res.message);
  if (res.type !== 'embedding') throw new Error('AI worker: unexpected embedding response');
  return res.vector;
}

export async function testModelInWorker(
  role: ModelRole,
  modelsDir: string,
  resources: AiResourceSettings
): Promise<{ ok: boolean; message: string; vectorDim?: number }> {
  const child = ensureAiWorker();
  const timeoutMs = role === 'search-siglip2' ? 180_000 : 600_000;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      child.off('message', onMessage);
      reject(new Error('Тест модели занял слишком много времени'));
    }, timeoutMs);

    const onMessage = (msg: WorkerResponse) => {
      if (msg.type === 'test-result' && msg.role === role) {
        clearTimeout(timer);
        child.off('exit', onExit);
        child.off('message', onMessage);
        resolve({ ok: msg.ok, message: msg.message, vectorDim: msg.vectorDim });
      }
      if (msg.type === 'error') {
        clearTimeout(timer);
        child.off('exit', onExit);
        child.off('message', onMessage);
        reject(new Error(msg.message));
      }
    };

    const onExit = () => {
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('message', onMessage);
      reject(new Error('AI worker завершился'));
    };
    child.once('exit', onExit);
    child.on('message', onMessage);
    try {
      child.postMessage({ type: 'test-model', role, modelsDir, resources } satisfies WorkerRequest);
    } catch {
      onExit();
    }
  });
}

export function getModelsDir(): string {
  return path.join(app.getPath('userData'), 'models');
}
