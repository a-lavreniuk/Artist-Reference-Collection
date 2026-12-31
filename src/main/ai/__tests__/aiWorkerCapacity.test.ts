import { expect, it, vi } from 'vitest';
import { pingAiWorker, shutdownAiWorker } from '../aiWorkerBridge';

const child = vi.hoisted(() => ({ on: vi.fn(), postMessage: vi.fn(), kill: vi.fn() }));
vi.mock('electron', () => ({ utilityProcess: { fork: () => child } }));

it('bounds requests when the worker stops responding and frees pending callers on shutdown', async () => {
  const requests = Array.from({ length: 256 }, () => pingAiWorker());
  try {
    expect(child.postMessage).toHaveBeenCalledTimes(256);
    expect(await pingAiWorker()).toBe(false);
    expect(child.postMessage).toHaveBeenCalledTimes(256);
  } finally {
    shutdownAiWorker();
  }
  expect((await Promise.all(requests)).every(value => !value)).toBe(true);
});
