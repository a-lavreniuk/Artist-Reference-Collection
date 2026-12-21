import { useEffect, useSyncExternalStore } from 'react';
import type { AutoImportSnapshot } from '@arc-main-shared/autoImport';

let snapshot: AutoImportSnapshot | null = null;
let fetching: Promise<void> | null = null;
let dirty = false;
let generation = 0;
const listeners = new Set<() => void>();

function publish(value: AutoImportSnapshot | null): void {
  snapshot = value;
  for (const listener of listeners) listener();
}

export function refreshAutoImportSnapshot(): Promise<void> {
  const arc = window.arc;
  const readSnapshot = arc?.autoImportSnapshot;
  if (!readSnapshot) return Promise.resolve();
  dirty = true;
  if (fetching) return fetching;
  fetching = Promise.resolve().then(async () => {
    try {
      do {
        dirty = false;
        const requestGeneration = generation;
        try {
          const value = await readSnapshot.call(arc);
          if (requestGeneration === generation) publish(value);
        } catch {
          // Keep the last snapshot on a transient IPC failure.
        }
      } while (dirty);
    } finally {
      fetching = null;
    }
  });
  return fetching;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAutoImportSnapshot(): AutoImportSnapshot | null {
  return useSyncExternalStore(subscribe, () => snapshot, () => null);
}

export function useAutoImportSubscription(): void {
  useEffect(() => {
    const refresh = () => { void refreshAutoImportSnapshot(); };
    const onLibraryChanged = () => {
      generation += 1;
      publish(null);
      refresh();
    };
    const unsubscribe = window.arc?.onAutoImportChanged?.(refresh);
    window.addEventListener('arc:library-changed', onLibraryChanged);
    refresh();
    return () => {
      unsubscribe?.();
      window.removeEventListener('arc:library-changed', onLibraryChanged);
    };
  }, []);
}
