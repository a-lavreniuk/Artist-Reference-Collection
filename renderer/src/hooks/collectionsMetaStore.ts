import {
  ARC_CARDS_CHANGED_EVENT,
  ARC_COLLECTIONS_CHANGED_EVENT,
  getCollectionsSidebarMeta
} from '../services/db';
import type { CollectionsSidebarMeta } from '../services/db/collections';
import type { CardEdit } from '../services/db/events';

type Listener = () => void;

let snapshot: CollectionsSidebarMeta | null = null;
let inflight: Promise<CollectionsSidebarMeta> | null = null;
const listeners = new Set<Listener>();
let windowBound = false;

function emit(): void {
  listeners.forEach((listener) => listener());
}

function bindWindow(): void {
  if (windowBound || typeof window === 'undefined') return;
  windowBound = true;
  const refresh = () => {
    void loadCollectionsMeta({ force: true });
  };
  window.addEventListener(ARC_COLLECTIONS_CHANGED_EVENT, refresh);
  window.addEventListener(ARC_CARDS_CHANGED_EVENT, (event) => {
    const edit = (event as CustomEvent<CardEdit>).detail;
    if (snapshot && !edit?.collectionsChanged && Array.isArray(edit?.cardIds)) {
      const changed = new Set(edit.cardIds);
      const visible = Object.values(snapshot.previews).some((rows) =>
        rows.some((card) => changed.has(card.id))
      );
      if (!visible) return;
    }
    refresh();
  });
  window.addEventListener('arc:library-changed', refresh);
  window.addEventListener('storage', refresh);
}

export function getCollectionsMetaSnapshot(): CollectionsSidebarMeta | null {
  return snapshot;
}

export function subscribeCollectionsMeta(listener: Listener): () => void {
  listeners.add(listener);
  bindWindow();
  return () => {
    listeners.delete(listener);
  };
}

export async function loadCollectionsMeta(options?: {
  force?: boolean;
}): Promise<CollectionsSidebarMeta> {
  if (!options?.force && snapshot && !inflight) return snapshot;
  if (inflight) return inflight;
  inflight = getCollectionsSidebarMeta(4)
    .then((meta) => {
      snapshot = meta;
      emit();
      return meta;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
