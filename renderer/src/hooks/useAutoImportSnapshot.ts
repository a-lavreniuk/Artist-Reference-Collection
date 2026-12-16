import { useEffect, useSyncExternalStore } from 'react';
import type { AutoImportSnapshot } from '@arc-main-shared/autoImport';

let snapshot: AutoImportSnapshot | null = null;
let fetching = false;
let dirty = false;
let generation = 0;
const listeners = new Set<() => void>();

function publish(value: AutoImportSnapshot | null): void {
  snapshot = value;
  for (const listener of listeners) listener();
}

export async function refreshAutoImportSnapshot(): Promise<void> {
  if (!window.arc?.autoImportSnapshot) return;
  if (fetching) {
    dirty = true;
    return;
  }
  fetching = true;
  try {
    do {
      dirty = false;
      const requestGeneration = generation;
      const value = await window.arc.autoImportSnapshot();
      if (requestGeneration === generation) publish(value);
    } while (dirty);
  } catch {
    // Keep the last snapshot on a transient IPC failure.
  } finally {
    fetching = false;
  }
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
