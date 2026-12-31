import type { LibraryScope } from '../search/libraryScopeUrl';
import type {
  GalleryAdvancedFilters,
  GalleryFilterPresetPayload,
  GalleryFilterStats,
  GallerySortState,
  SavedFilterPreset
} from '../components/gallery/galleryFilterTypes';
import type { CardRecord, CollectionRecord, MoodboardBoardV1 } from './arcSchema';
import type { CategoryRecord, TagRecord } from './db';
import type { TagDeleteUndo, TagMergeUndo } from '../arc-global';

export type StorageListCardsParams = {
  offset: number;
  limit: number;
  libraryScope?: LibraryScope;
  selectedTagIds?: string[];
  cardIdExact?: string | null;
  collectionId?: string | null;
  moodboardCardIds?: string[] | null;
  advancedFilters?: GalleryAdvancedFilters;
  sort?: GallerySortState;
};

export type StorageListCardIdsParams = StorageListCardsParams & {
  aroundCardId?: string;
  radius?: number;
};

function arc() {
  if (!window.arc) throw new Error('API недоступен');
  return window.arc;
}

let ensureReadyPromise: Promise<void> | null = null;

export async function storageEnsureReady(): Promise<void> {
  if (!ensureReadyPromise) {
    ensureReadyPromise = (async () => {
      const res = await arc().storageEnsureReady();
      if (!res.ok) throw new Error(res.error ?? 'Библиотека не готова');
    })().finally(() => {
      ensureReadyPromise = null;
    });
  }
  return ensureReadyPromise;
}

export async function storageListCards(params: StorageListCardsParams): Promise<CardRecord[]> {
  return arc().storageListCards(params);
}

export async function storageListCardIds(params: StorageListCardIdsParams): Promise<string[]> {
  return arc().storageListCardIds(params);
}

export async function storageListCardsSharingTags(
  tagIds: string[],
  excludeCardId: string,
  limit = 800
): Promise<CardRecord[]> {
  return arc().storageListCardsSharingTags({ tagIds, excludeCardId, limit });
}

export async function storageGetCard(
  cardId: string,
  libraryId?: string
): Promise<CardRecord | null> {
  return arc().storageGetCard(libraryId ? { cardId, libraryId } : cardId);
}

export async function storageSetVideoPreviewFrame(cardId: string, frameMs: number): Promise<CardRecord> {
  return arc().setVideoPreviewFrame(cardId, frameMs);
}

export async function copyVideoFrameToClipboard(cardId: string, frameMs: number): Promise<void> {
  await arc().copyVideoFrameToClipboard(cardId, frameMs);
}

export async function saveVideoFrameToCardFolder(
  cardId: string,
  frameMs: number
): Promise<{ relativePath: string }> {
  return arc().saveVideoFrameToCardFolder(cardId, frameMs);
}

export async function storageUpdateCard(
  cardId: string,
  patch: {
    automaticTags?: boolean;
    tagIds?: string[];
    collectionIds?: string[];
    description?: string;
    name?: string;
    linkUrl?: string;
    rating?: number;
    customFields?: Record<string, string | string[]>;
    annotations?: CardRecord['annotations'];
  }
): Promise<void> {
  return arc().storageUpdateCard(cardId, patch);
}

export async function storageWipeCustomField(fieldId: string): Promise<void> {
  return arc().storageWipeCustomField(fieldId);
}

export async function storageGetLibrarySettings() {
  return arc().storageGetLibrarySettings();
}

export async function storagePatchLibrarySettings(payload: {
  detailCardTemplate?: unknown;
  systemFilterLayout?: unknown;
}) {
  return arc().storagePatchLibrarySettings(payload);
}

export async function storageInsertCardsMetadata(
  cards: Array<{
    id: string;
    tagIds: string[];
    collectionIds: string[];
    description?: string;
    format?: string;
    width?: number;
    height?: number;
    fileSize?: number;
    fileSizeMb?: number;
    dateModified?: string;
  }>
): Promise<void> {
  return arc().storageInsertCardsMetadata(cards);
}

export async function storageSoftDeleteCard(cardId: string, libraryId?: string): Promise<void> {
  return arc().storageSoftDeleteCard(cardId, libraryId);
}

export type RestoreCardOptions = {
  libraryId?: string;
  destinationLibraryId?: string;
  sourceLibraryRoot?: string;
};

export type RestoreCardResult = { ok: true } | { ok: false; error: string };

export async function storageRestoreCard(
  cardId: string,
  options?: RestoreCardOptions
): Promise<RestoreCardResult> {
  if (!options?.libraryId && !options?.destinationLibraryId && !options?.sourceLibraryRoot) {
    return arc().storageRestoreCard(cardId);
  }
  return arc().storageRestoreCard({
    cardId,
    libraryId: options.libraryId,
    destinationLibraryId: options.destinationLibraryId,
    sourceLibraryRoot: options.sourceLibraryRoot
  });
}

export async function storagePermanentDeleteCard(
  cardId: string,
  confirmToken: string,
  libraryId?: string
): Promise<void> {
  return arc().storagePermanentDeleteCard(cardId, confirmToken, libraryId);
}

export async function storageEmptyTrash(confirmToken: string): Promise<number> {
  return arc().storageEmptyTrash(confirmToken);
}

export async function storageCountCards(
  filter: 'all' | 'images' | 'videos',
  libraryScope: LibraryScope = 'all'
): Promise<number> {
  return arc().storageCountCards({ filter, libraryScope });
}

export async function storageCountCardsWithTagIds(tagIds: string[]): Promise<number> {
  return arc().storageCountCardsWithTagIds(tagIds);
}

export async function storageListCategories(): Promise<CategoryRecord[]> {
  return arc().storageListCategories();
}

export async function storageUpsertCategory(cat: CategoryRecord): Promise<void> {
  return arc().storageUpsertCategory(cat);
}

export async function storageDeleteCategory(id: string): Promise<void> {
  return arc().storageDeleteCategory(id);
}

export async function storageListTagsByCategory(categoryId: string): Promise<TagRecord[]> {
  return arc().storageListTagsByCategory(categoryId);
}

export async function storageListAllTags(): Promise<TagRecord[]> {
  return arc().storageListAllTags();
}

export async function storageUpsertTag(tag: TagRecord): Promise<void> {
  return arc().storageUpsertTag(tag);
}

export async function storageDeleteTag(tagId: string): Promise<void> {
  return arc().storageDeleteTag(tagId);
}

export async function storageMergeTags(payload: {
  targetTagId: string;
  sourceTagIds: string[];
  targetMetadata: { name: string; description?: string; tooltipImage?: string };
}): Promise<TagMergeUndo> {
  return arc().storageMergeTags(payload);
}

export async function storageUndoMergeTags(undo: TagMergeUndo): Promise<void> {
  return arc().storageUndoMergeTags(undo);
}

export async function storageDeleteTags(tagIds: string[]): Promise<TagDeleteUndo> {
  return arc().storageDeleteTags(tagIds);
}

export async function storageUndoDeleteTags(undo: TagDeleteUndo): Promise<void> {
  return arc().storageUndoDeleteTags(undo);
}

export async function storageListCollections(): Promise<CollectionRecord[]> {
  return arc().storageListCollections();
}

export async function storageUpsertCollection(col: CollectionRecord): Promise<void> {
  return arc().storageUpsertCollection(col);
}

export async function storageDeleteCollection(id: string): Promise<void> {
  return arc().storageDeleteCollection(id);
}

export async function storageMergeCollection(payload: {
  sourceId: string;
  targetId: string;
}): Promise<void> {
  return arc().storageMergeCollection(payload);
}

export async function storageDuplicateCollection(sourceId: string): Promise<CollectionRecord> {
  return arc().storageDuplicateCollection(sourceId);
}

export async function storageMoveCollection(payload: {
  sectionId: string;
  newParentId: string;
}): Promise<void> {
  return arc().storageMoveCollection(payload);
}

export async function storageCollectionCounts(): Promise<Record<string, number>> {
  return arc().storageCollectionCounts();
}

export async function storageCollectionPreviewSlices(
  limitPerCollection: number
): Promise<Record<string, CardRecord[]>> {
  return arc().storageCollectionPreviewSlices(limitPerCollection);
}

export async function storageCollectionsSidebar(payload: {
  previewLimit?: number;
  advancedFilters?: GalleryAdvancedFilters;
}): Promise<{
  collections: CollectionRecord[];
  counts: Record<string, number>;
  previews: Record<string, CardRecord[]>;
}> {
  return arc().storageCollectionsSidebar(payload);
}

export async function storageCollectionStats(
  collectionId: string
): Promise<{ cardCount: number; totalSizeMb: number; createdAt: string } | null> {
  return arc().storageCollectionStats(collectionId);
}

export async function storageGetMoodboard(): Promise<{
  version: 1;
  moodboardCardIds: string[];
  moodboardBoard?: MoodboardBoardV1;
}> {
  return arc().storageGetMoodboard();
}

export async function storageSaveMoodboard(data: {
  version: 1;
  moodboardCardIds: string[];
  moodboardBoard?: MoodboardBoardV1;
}): Promise<void> {
  return arc().storageSaveMoodboard(data);
}

export async function storageGetSystem(): Promise<{
  version: 1;
  schemaVersion: number;
  duplicateSimilarityThresholdPct: number;
} | null> {
  return arc().storageGetSystem();
}

export async function storageSaveSystem(data: {
  version: 1;
  schemaVersion: number;
  duplicateSimilarityThresholdPct: number;
}): Promise<void> {
  return arc().storageSaveSystem(data);
}

export async function storageSkippedPairs(): Promise<[string, string][]> {
  return arc().storageSkippedPairs();
}

export async function storageAddSkippedPair(idA: string, idB: string): Promise<void> {
  return arc().storageAddSkippedPair(idA, idB);
}

export async function storageCardsPhash(): Promise<
  Array<{ id: string; phash: { rotHashes: [string, string, string, string]; hist: number[] } }>
> {
  return arc().storageCardsPhash();
}

export async function storageGalleryFilterStats(payload: {
  libraryScope?: LibraryScope;
  selectedTagIds?: string[];
  cardIdExact?: string | null;
  collectionId?: string | null;
  moodboardCardIds?: string[] | null;
}): Promise<GalleryFilterStats | null> {
  return arc().storageGalleryFilterStats(payload);
}

export async function storageListFilterPresets(): Promise<SavedFilterPreset[]> {
  return arc().storageListFilterPresets();
}

export async function storageUpsertFilterPreset(
  id: string,
  name: string,
  payload: GalleryFilterPresetPayload
): Promise<void> {
  return arc().storageUpsertFilterPreset({ id, name, payload });
}

export async function storageDeleteFilterPreset(id: string): Promise<void> {
  return arc().storageDeleteFilterPreset(id);
}

export async function storageRenameFilterPreset(id: string, name: string): Promise<void> {
  return arc().storageRenameFilterPreset({ id, name });
}

export async function storageBackfillDuration(): Promise<{ updated: number; failed: number }> {
  return arc().storageBackfillDuration();
}
