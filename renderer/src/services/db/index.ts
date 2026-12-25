export type {
  NavbarMetrics,
  CategoryWeight,
  CategoryRecord,
  TagRecord,
  CategoryStats,
  CollectionStats,
  CardRecord,
  CollectionRecord
} from './types';

export { CATEGORY_WEIGHT_SCORE } from './types';

export {
  ARC_CATEGORIES_CHANGED_EVENT,
  ARC_TAGS_CHANGED_EVENT,
  ARC_CARDS_CHANGED_EVENT,
  ARC_COLLECTIONS_CHANGED_EVENT,
  ARC_MOODBOARD_BOARD_CHANGED_EVENT,
  notifyCategoriesChanged,
  notifyTagsChanged
} from './events';

export { invalidateLibraryCache, invalidateTagsCache, readTagsUnified } from './backend';

export {
  getAllCategories,
  getVisibleCategories,
  isCategoryVisibleForLibrary,
  addCategory,
  updateCategoryName,
  updateCategoryColorHex,
  updateCategoryWeight,
  updateCategoryDescription,
  updateCategory,
  previewCategoryVisibilityChange,
  getCategoryStats,
  moveCategory,
  reorderCategoryToIndex,
  deleteCategory,
  getTagsByCategory,
  addTag,
  updateTag,
  deleteTag,
  getDuplicateSimilarityThresholdPct,
  setDuplicateSimilarityThresholdPct,
  addSkippedDuplicatePair,
  mergeTags,
  undoMergeTags,
  deleteTags,
  undoDeleteTags,
  moveTagToCategory
} from './categories';
export type { TagMergeMetadata } from './categories';

export {
  getAllCollections,
  getCollectionsSidebarMeta,
  getCollectionById,
  addCollection,
  updateCollection,
  renameCollection,
  reorderCollectionToIndex,
  getCollectionStats,
  deleteCollection,
  mergeCollectionInto,
  duplicateCollection,
  moveCollectionToParent
} from './collections';

export {
  getMoodboardCardIds,
  isCardInMoodboard,
  addCardToMoodboard,
  getMoodboardBoard,
  saveMoodboardBoard,
  isCardOnBoard,
  listMoodboardCards,
  removeCardFromMoodboard,
  toggleCardInMoodboard
} from './moodboard';

export {
  listCardsSorted,
  listCardsPage,
  listCardIdsPage,
  listCardsInCollection,
  getCardById,
  getCollectionCardCounts,
  getCollectionPreviewSlices,
  listSimilarCards,
  insertImportedCards,
  updateCardPayload,
  wipeCustomFieldValues,
  softDeleteCard,
  softDeleteCards,
  restoreCard,
  permanentDeleteCard,
  emptyTrash,
  deleteCard,
  setVideoPreviewFrame
} from './cards';

export { LIST_CARDS_PAGE_SIZE, listAllCardsPaginated } from './listAllCardsPaginated';

export {
  isLibraryConfigured,
  getNavbarMetrics,
  loadLibraryMetadataSnapshot
} from './library';
