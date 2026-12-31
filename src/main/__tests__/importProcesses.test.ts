import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureAiWorker, shutdownAiWorker, testModelInWorker } from '../ai/aiWorkerBridge';
import { shutdownArcMediaServer, startArcMediaServer, getArcMediaServerOrigin } from '../media/mediaServerHost';
import { classifyDroppedPaths } from '../importPathUtils';
import { pathsFromFileList, pathsFromDroppedDataTransfer } from '../../preload/fileDropBridge';

const mocks = vi.hoisted(() => ({ fork: vi.fn(), getPathForFile: vi.fn() }));
vi.mock('electron', () => ({
  app: { isPackaged: true }, utilityProcess: { fork: mocks.fork }, webUtils: { getPathForFile: mocks.getPathForFile }
}));
function worker() {
  const proc = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
  mocks.fork.mockReturnValueOnce(proc);
  return proc;
}
afterEach(() => {
  shutdownAiWorker();
  shutdownArcMediaServer();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('reuses a starting AI worker and ignores an old exit after replacement', () => {
  const old = worker();
  expect(ensureAiWorker()).toBe(old);
  expect(ensureAiWorker()).toBe(old);
  shutdownAiWorker();
  const next = worker();
  expect(ensureAiWorker()).toBe(next);
  old.emit('exit', 0);
  expect(ensureAiWorker()).toBe(next);
  expect(mocks.fork).toHaveBeenCalledTimes(2);
});

it('rejects an active model test immediately when the worker exits', async () => {
  const first = worker();
  const result = testModelInWorker('search-siglip2', 'models', { threads: 2, gpuLayers: 0, maxRamMb: 2048 });
  worker();
  first.emit('exit', 1);
  await expect(result).rejects.toThrow('AI worker');
});

it('does not restart a stopped media server or accept stale ready events', async () => {
  vi.useFakeTimers();
  const first = worker();
  const ready = startArcMediaServer(null);
  first.emit('message', { type: 'ready', origin: 'http://127.0.0.1:1234' });
  await ready;
  first.emit('exit', 1);
  shutdownArcMediaServer();
  first.emit('message', { type: 'ready', origin: 'http://127.0.0.1:1234' });
  vi.advanceTimersByTime(16000);
  expect(getArcMediaServerOrigin()).toBeNull();
  expect(mocks.fork).toHaveBeenCalledOnce();
});

it('accepts OS-backed drops and ignores file names supplied only as text', () => {
  const dt = { getData: () => 'file:///sample.png', files: { length: 0 } } as unknown as DataTransfer;
  expect(pathsFromDroppedDataTransfer(dt)).toEqual([]);
  mocks.getPathForFile.mockReturnValueOnce('sample.png');
  expect(pathsFromFileList([{} as File])).toEqual(['sample.png']);
  mocks.getPathForFile.mockReturnValueOnce('sample.png');
  expect(pathsFromDroppedDataTransfer({ files: { length: 1, item: () => ({}) } } as unknown as DataTransfer)).toEqual(['sample.png']);
});

it('classifies existing folders once and rejects unsupported files', async () => {
  expect(await classifyDroppedPaths([__dirname, path.resolve('package.json'), __dirname, 'relative.jpg']))
    .toEqual({ directories: [__dirname], files: [] });
});
