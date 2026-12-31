import type {
  GalleryAdvancedFilters,
  GalleryFilterPresetPayload,
  GalleryFilterStats,
  GallerySortState,
  SavedFilterPreset
} from './components/gallery/galleryFilterTypes';
import type { ArcMetadataV1, CardRecord, CollectionRecord, MoodboardBoardV1 } from './services/arcSchema';

export {};

export type ArcImportedMediaRow = {
  id: string;
  type: 'image' | 'video';
  originalRelativePath: string;
  thumbRelativePath: string;
  thumbSRelativePath?: string;
  thumbMRelativePath?: string;
  thumbLRelativePath?: string;
  dominantColorHex?: string;
  fileSize: number;
  fileSizeMb?: number;
  addedAt: string;
  dateModified?: string;
  width?: number;
  height?: number;
  format?: string;
};

/** Снимок каталога и карточек до слияния меток; возвращается в main для отмены. */
export type TagMergeUndo = {
  targetTagId: string;
  previousTarget: unknown;
  removedTags: unknown[];
  cards: Array<{ libraryPath: string; cardId: string; tagIds: string[] }>;
};

/** Снимок каталога и карточек до удаления меток; возвращается в main для отмены. */
export type TagDeleteUndo = {
  removedTags: unknown[];
  cards: Array<{ libraryPath: string; cardId: string; tagIds: string[] }>;
  /** Библиотека не выбрана: метки хранились локально, восстановление идёт мимо main. */
  local?: boolean;
};

export type ArcImportFileResult =
  | { ok: true; row: ArcImportedMediaRow; path: string }
  | { ok: false; error: string; path: string };

export type ArcImportFilesResponse = {
  results: ArcImportFileResult[];
  cancelled: boolean;
};

export type ArcLibraryListItem = {
  id: string;
  name: string;
  path: string;
  active: boolean;
  cardCount?: number;
  sizeBytes?: number;
};

export type AutoImportLibrarySettings = {
  enabled?: boolean;
  folderPath?: string | null;
  sourceFilesAction?: import('./services/appPreferences').ImportSourceFilesAction;
};

declare global {
  interface Window {
    arc?: {
      getLibraryPath: () => Promise<string | null>;
      listLibraries: () => Promise<{ ok: true; libraries: ArcLibraryListItem[] }>;
      getLibraryMigrationStatus: () => Promise<
        { status: 'ok' } | { status: 'needs_wrap_name'; legacyPath: string }
      >;
      completeLibraryWrapMigration: (name: string) => Promise<{ ok: boolean; error?: string }>;
      createLibraryInContainer: (payload: { name: string; parentHint?: string | null }) => Promise<
        | { ok: true; library: ArcLibraryListItem }
        | { ok: false; error: string; fieldError?: boolean }
      >;
      switchActiveLibrary: (libraryId: string) => Promise<
        { ok: true; path: string } | { ok: false; error: string }
      >;
      openLibraryOrContainer: (absPath: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
      renameLibrary: (payload: { id: string; name: string }) => Promise<
        | { ok: true; library: ArcLibraryListItem }
        | { ok: false; error: string; fieldError?: boolean }
      >;
      deleteLibrary: (payload: { id: string; mode: 'disk' | 'unlink'; confirmToken?: string }) => Promise<
        { ok: true; switchedToId: string | null } | { ok: false; error: string }
      >;
      reorderLibraries: (orderedIds: string[]) => Promise<{ ok: true } | { ok: false; error: string }>;
      getLibraryContainerName: () => Promise<string>;
      getParentLibraryPath: () => Promise<string | null>;
      setActiveMediaTab: (tab: 'gallery' | 'collections' | 'moodboard' | null) => void;
      getMediaServerOrigin: () => string | null;
      setLibraryPath: (absPath: string) => Promise<{ ok: boolean; error?: string }>;
      createLibraryFolder: () => Promise<
        | { ok: true; absPath: string; folderName: string; existingArcLibrary: boolean }
        | { ok: false; error: string }
      >;
      validateLibraryFolder: (absPath: string) => Promise<{ ok: boolean; valid: boolean }>;
      pickLibraryFolder: () => Promise<string | null>;
      getDefaultLibraryParent: () => Promise<string>;
      getDefaultLibraryFolderName: () => Promise<string>;
      setMainWindowOnboardingMode: (enabled: boolean) => Promise<{ ok: boolean }>;
      readMetadata: () => Promise<ArcMetadataV1 | null>;
      writeMetadata: (data: ArcMetadataV1) => Promise<void>;
      pickImageFiles: () => Promise<string[]>;
      pickMediaFiles: () => Promise<string[]>;
      getPathsForDroppedFiles: (files: FileList | File[]) => string[];
      getPathsForDroppedDataTransfer: (dt: DataTransfer) => string[];
      onFileDrop: (cb: (paths: string[]) => void) => () => void;
      classifyDroppedPaths?: (
        absolutePaths: string[]
      ) => Promise<{ files: string[]; directories: string[] }>;
      listImportableFilesInDirectory?: (folderPath: string) => Promise<string[]>;
      importFiles: (absolutePaths: string[]) => Promise<ArcImportFilesResponse>;
      abortImportFiles?: () => void;
      notifyImportQueueIdle?: () => void;
      writeClipboardImageTemp?: () => Promise<{ ok: true; path: string } | { ok: false }>;
      readClipboardFilePaths?: () => Promise<string[]>;
      deleteClipboardImportTemp?: (absPath: string) => Promise<{ ok: true } | { ok: false }>;
      storageEnsureReady: () => Promise<{ ok: true } | { ok: false; error: string }>;
      storageListCards: (params: {
        offset: number;
        limit: number;
        libraryScope?: 'all' | 'untagged' | 'trash';
        selectedTagIds?: string[];
        cardIdExact?: string | null;
        collectionId?: string | null;
        moodboardCardIds?: string[] | null;
        advancedFilters?: GalleryAdvancedFilters;
        sort?: GallerySortState;
      }) => Promise<CardRecord[]>;
      storageListCardIds: (params: {
        offset: number;
        limit: number;
        libraryScope?: 'all' | 'untagged' | 'trash';
        selectedTagIds?: string[];
        cardIdExact?: string | null;
        collectionId?: string | null;
        moodboardCardIds?: string[] | null;
        advancedFilters?: GalleryAdvancedFilters;
        sort?: GallerySortState;
        aroundCardId?: string;
        radius?: number;
      }) => Promise<string[]>;
      storageListCardsSharingTags: (payload: {
        tagIds: string[];
        excludeCardId: string;
        limit?: number;
      }) => Promise<CardRecord[]>;
      storageGetCard: (
        cardIdOrPayload: string | { cardId: string; libraryId?: string }
      ) => Promise<CardRecord | null>;
      storageEnsureCardMediaMeta: (
        cardIdOrPayload: string | { cardId: string; libraryId?: string }
      ) => Promise<CardRecord | null>;
      setVideoPreviewFrame: (cardId: string, frameMs: number) => Promise<CardRecord>;
      saveVideoFrameToCardFolder: (cardId: string, frameMs: number) => Promise<{ relativePath: string }>;
      copyVideoFrameToClipboard: (cardId: string, frameMs: number) => Promise<{ ok: true }>;
      storageGetCardDisplayPalette: (cardId: string) => Promise<Array<{ hex: string; pct: number }>>;
      storageUpdateCard: (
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
          annotations?: Array<{
            id: string;
            x: number;
            y: number;
            w: number;
            h: number;
            text: string;
            createdAt: string;
            timeMs?: number;
          }>;
        }
      ) => Promise<void>;
      storageWipeCustomField: (fieldId: string) => Promise<void>;
      storageGetLibrarySettings: () => Promise<{
        detailCardTemplate: import('../../src/main/shared/detailCardTemplate').DetailCardTemplateV1;
        systemFilterLayout: {
          order: string[];
          visible: Record<string, boolean>;
        };
      } | null>;
      storagePatchLibrarySettings: (payload: {
        detailCardTemplate?: unknown;
        systemFilterLayout?: unknown;
      }) => Promise<{
        detailCardTemplate: import('../../src/main/shared/detailCardTemplate').DetailCardTemplateV1;
        systemFilterLayout: {
          order: string[];
          visible: Record<string, boolean>;
        };
      }>;
      storageInsertCardsMetadata: (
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
      ) => Promise<void>;
      storageChangeCardMembership: (change: import('@arc-main-shared/cardMembership').CardMembershipChange) => Promise<string[]>;
      storageSoftDeleteCards: (cards: Array<{ cardId: string; libraryId?: string }>) => Promise<void>;
      storageSoftDeleteCard: (cardId: string, libraryId?: string) => Promise<void>;
      storageRestoreCard: (
        payload:
          | string
          | {
              cardId: string;
              libraryId?: string;
              destinationLibraryId?: string;
              sourceLibraryRoot?: string;
            }
      ) => Promise<{ ok: true } | { ok: false; error: string }>;
      storagePermanentDeleteCard: (
        cardId: string,
        confirmToken: string,
        libraryId?: string
      ) => Promise<void>;
      storageEmptyTrash: (confirmToken: string) => Promise<number>;
      purgeExpiredTrash?: () => Promise<{ deleted: number }>;
      storageCountCards: (
        filterOrPayload: 'all' | 'images' | 'videos' | { filter: 'all' | 'images' | 'videos'; libraryScope?: 'all' | 'untagged' | 'trash' }
      ) => Promise<number>;
      storageCountCardsWithTagIds: (tagIds: string[]) => Promise<number>;
      storageGalleryFilterStats: (payload: {
        libraryScope?: 'all' | 'untagged' | 'trash';
        selectedTagIds?: string[];
        cardIdExact?: string | null;
        collectionId?: string | null;
        moodboardCardIds?: string[] | null;
      }) => Promise<GalleryFilterStats | null>;
      storageListFilterPresets: () => Promise<SavedFilterPreset[]>;
      storageUpsertFilterPreset: (payload: {
        id: string;
        name: string;
        payload: GalleryFilterPresetPayload;
      }) => Promise<void>;
      storageDeleteFilterPreset: (id: string) => Promise<void>;
      storageRenameFilterPreset: (payload: { id: string; name: string }) => Promise<void>;
      storageBackfillDuration: () => Promise<{ updated: number; failed: number }>;
      onImportFilesProgress: (
        cb: (p: { current: number; total: number; message?: string; etaMs?: number | null }) => void
      ) => () => void;
      storageListCategories: () => Promise<CategoryRecord[]>;
      storageUpsertCategory: (cat: CategoryRecord) => Promise<void>;
      storageDeleteCategory: (id: string) => Promise<void>;
      storagePreviewCategoryVisibilityChange: (payload: {
        categoryId: string;
        visibilityMode: 'all' | 'libraries';
        visibilityLibraryIds: string[];
      }) => Promise<{ cardsAffected: number; libraryIdsLosing: string[] }>;
      storageApplyCategoryVisibility: (payload: {
        categoryId: string;
        visibilityMode: 'all' | 'libraries';
        visibilityLibraryIds: string[];
        category: CategoryRecord;
      }) => Promise<{ ok: true; stripped: number } | { ok: false; error: string }>;
      storageListTagsByCategory: (categoryId: string) => Promise<TagRecord[]>;
      storageListAllTags: () => Promise<TagRecord[]>;
      storageUpsertTag: (tag: TagRecord) => Promise<void>;
      storageDeleteTag: (tagId: string) => Promise<void>;
      storageMergeTags: (payload: {
        targetTagId: string;
        sourceTagIds: string[];
        targetMetadata: { name: string; description?: string; tooltipImage?: string };
      }) => Promise<TagMergeUndo>;
      storageUndoMergeTags: (undo: TagMergeUndo) => Promise<void>;
      storageDeleteTags: (tagIds: string[]) => Promise<TagDeleteUndo>;
      storageUndoDeleteTags: (undo: TagDeleteUndo) => Promise<void>;
      storageListCollections: () => Promise<CollectionRecord[]>;
      storageUpsertCollection: (col: CollectionRecord) => Promise<void>;
      storageDeleteCollection: (id: string) => Promise<void>;
      storageMergeCollection: (payload: { sourceId: string; targetId: string }) => Promise<void>;
      storageDuplicateCollection: (sourceId: string) => Promise<CollectionRecord>;
      storageMoveCollection: (payload: { sectionId: string; newParentId: string }) => Promise<void>;
      storageCollectionCounts: () => Promise<Record<string, number>>;
      storageCollectionPreviewSlices: (limit: number) => Promise<Record<string, CardRecord[]>>;
      storageCollectionsSidebar: (payload: {
        previewLimit?: number;
        advancedFilters?: GalleryAdvancedFilters;
      }) => Promise<{
        collections: CollectionRecord[];
        counts: Record<string, number>;
        previews: Record<string, CardRecord[]>;
      }>;
      storageCollectionStats: (collectionId: string) => Promise<{
        cardCount: number;
        totalSizeMb: number;
        createdAt: string;
      } | null>;
      storageGetMoodboard: () => Promise<{
        version: 1;
        moodboardCardIds: string[];
        moodboardBoard?: MoodboardBoardV1;
      }>;
      storageSaveMoodboard: (data: {
        version: 1;
        moodboardCardIds: string[];
        moodboardBoard?: MoodboardBoardV1;
      }) => Promise<void>;
      storageGetSystem: () => Promise<{
        version: 1;
        schemaVersion: number;
        duplicateSimilarityThresholdPct: number;
      } | null>;
      storageSaveSystem: (data: {
        version: 1;
        schemaVersion: number;
        duplicateSimilarityThresholdPct: number;
      }) => Promise<void>;
      storageSkippedPairs: () => Promise<[string, string][]>;
      storageAddSkippedPair: (idA: string, idB: string) => Promise<void>;
      storageCardsPhash: () => Promise<
        Array<{ id: string; phash: { rotHashes: [string, string, string, string]; hist: number[] } }>
      >;
      onMigrationProgress: (cb: (p: { phase: string; current: number; total: number; message?: string }) => void) => () => void;
      toFileUrl: (path: string) => Promise<string | null>;
      toFileUrls: (paths: string[]) => Promise<Record<string, string>>;
      registerMediaStagingToken: (absPath: string) => Promise<string | null>;
      deleteFileIfInsideLibrary: (relativePath: string) => Promise<void>;
      showItemInFolder: (relativePath: string) => Promise<void>;
      openExternalUrl: (url: string) => Promise<{ ok: true } | { ok: false; error?: string }>;
      showAbsoluteInFolder: (absPath: string) => Promise<void>;
      saveMediaToFolder: (
        relativePath: string
      ) => Promise<{ ok: true; destinationPath: string } | { ok: false; canceled?: boolean; error?: string }>;

      dirIsEmpty: (absPath: string) => Promise<boolean>;
      migrateLibrary: (targetPath: string) => Promise<{ ok: true; oldLibraryPath: string } | { ok: false; error: string }>;
      trashPath: (absPath: string) => Promise<{ ok: true } | { ok: false; error?: string }>;
      readHistory: () => Promise<HistoryEntry[]>;
      appendHistoryLine: (message: string, segments?: HistorySegment[]) => Promise<void>;
      clearHistory: () => Promise<void>;
      verifyLibraryPaths: (relativePaths: string[]) => Promise<{ missing: string[] }>;
      scanLibraryOrphanFiles: (
        input: string[] | { paths: string[]; cardIds: string[] }
      ) => Promise<{ orphans: string[] }>;
      sumLibraryFilesBytes: (
        relativePaths: string[]
      ) => Promise<{ ok: true; totalBytes: number } | { ok: false; error: string }>;
      getLibraryDiskStats: (payload?: { libraryId?: string }) => Promise<
        | {
            ok: true;
            driveLabel: string;
            diskTotalBytes: number;
            diskFreeBytes: number;
            libraryFolderBytes: number;
          }
        | { ok: false; error: string }
      >;
      getLibraryStatistics: (payload?: { scope?: string }) => Promise<
        | {
            ok: true;
            totalCards: number;
            imageCards: number;
            videoCards: number;
            totalCollections: number;
            imageBytes: number;
            videoBytes: number;
            trashBytes: number;
            libraryFolderBytes: number;
            diskTotalBytes: number;
            diskFreeBytes: number;
            driveLabel: string;
            tagUsage: Record<string, number>;
          }
        | { ok: false; error: string }
      >;
      maintenanceBegin: (opts?: { silentUi?: boolean; reason?: string }) => Promise<{ ok: true; token: string }>;
      maintenanceEnd: (token: string) => Promise<{ ok: true } | { ok: false; error: string }>;
      requestDestructiveConfirm: (payload: {
        kind: 'empty-trash' | 'permanent-delete-card' | 'delete-library-disk' | 'duplicate-delete-card';
        binding?: string;
        uses?: number;
      }) => Promise<{ ok: true; token: string } | { ok: false; error: string }>;
      onMaintenance: (cb: (locked: boolean, meta?: { silentUi?: boolean }) => void) => () => void;
      onRendererShortcut?: (cb: (id: string) => void) => () => void;
      onAppMenuAction?: (
        cb: (
          action:
            | { type: 'navigate'; path: string; deliveryId: number }
            | { type: 'import-files'; paths: string[]; deliveryId: number }
        ) => void
      ) => () => void;
      takePendingAppMenuAction?: () => Promise<
        | { type: 'navigate'; path: string; deliveryId: number }
        | { type: 'import-files'; paths: string[]; deliveryId: number }
        | null
      >;
      showMainWindowFromMenu?: () => Promise<{ ok: boolean }>;

      getAppVersion: () => Promise<string>;
      getReleaseNotes: (version?: string) => Promise<{ buildDate: string; changes: string[] } | null>;
      listReleaseNotes: () => Promise<{
        versions: { version: string; buildDate: string; changes: string[] }[];
      }>;
      getLastSeenReleaseVersion: () => Promise<string | null>;
      setLastSeenReleaseVersion: (version: string) => Promise<{ ok: boolean }>;
      dismissUpdateVersion: (version: string) => Promise<{ ok: boolean }>;
      checkForUpdates: () => Promise<
        | { ok: true; updateInfo: unknown }
        | { ok: false; reason?: string }
      >;
      downloadUpdate: () => Promise<{ ok: boolean; cancelled?: boolean }>;
      cancelUpdateDownload?: () => Promise<{ ok: boolean }>;
      quitAndInstall: () => Promise<{ ok: boolean }>;
      windowMinimizeToTray: () => Promise<{ ok: boolean }>;
      windowToggleMaximize: () => Promise<{ ok: boolean; maximized?: boolean }>;
      windowCloseToTray: () => Promise<{ ok: boolean }>;
      getAppPreferences: () => Promise<import('./services/appPreferences').AppPreferencesV1>;
      setAppPreferences: (patch: Partial<import('./services/appPreferences').AppPreferencesV1>) => Promise<import('./services/appPreferences').AppPreferencesV1>;
      credentialAction: (target: 'extension' | 'mcp', action: 'copy' | 'rotate') => Promise<boolean>;
      onScreenshotSaved: (cb: (detail: { cardId: string }) => void) => () => void;
      onExtensionImportSaved?: (cb: (detail: { cardIds: string[]; collectionId?: string; quiet?: boolean }) => void) => () => void;
      onMcpTagCatalogChanged?: (cb: () => void) => () => void;
      openBugReportForm?: () => Promise<
        | { ok: true; formUrl: string }
        | { ok: false; error: string; code?: string }
      >;
      getBugReportFormUrl?: () => Promise<string | null>;
      getSupportDiagnostics: () => Promise<{ v: 1; events: { code: string; level: string; at: number }[] }>;
      submitSupportRequest: (payload: unknown) => Promise<{ ok: boolean; error?: string }>;
      onSupportOpen: (callback: () => void) => () => void;
      screenshotPickerConfirm?: (region: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => Promise<{ ok: boolean }>;
      screenshotPickerCancel?: () => Promise<{ ok: boolean }>;
      screenshotWindowPickerAtPoint?: (point: { x: number; y: number }) => Promise<{
        ok: boolean;
        window: { title: string; nativeId?: number; x: number; y: number; width: number; height: number } | null;
      }>;
      screenshotWindowPickerConfirm?: (payload: { title: string; nativeId?: number }) => Promise<{ ok: boolean }>;
      screenshotWindowPickerCancel?: () => Promise<{ ok: boolean }>;
      colorEyedropperStart?: () => Promise<
        { ok: true; hex: string } | { ok: false; cancelled?: boolean; error?: string }
      >;
      colorEyedropperGetFrame?: () => Promise<
        { ok: true; dataUrl: string; scaleFactor: number } | { ok: false }
      >;
      colorEyedropperConfirm?: (hex: string) => Promise<{ ok: boolean }>;
      colorEyedropperCancel?: () => Promise<{ ok: boolean }>;
      openCardViewer?: (payload: {
        cardIds: string[];
        startIndex?: number;
        context?: { kind: 'library' | 'moodboard' | 'collection'; name?: string };
      }) => Promise<{ ok: boolean }>;
      cardViewerSetAlwaysOnTop?: (enabled: boolean) => Promise<{ ok: boolean }>;
      cardViewerSetOpacity?: (value: number) => Promise<{ ok: boolean }>;
      cardViewerClose?: () => Promise<{ ok: boolean }>;
      cardViewerResolvePath?: (relativePath: string) => Promise<string | null>;
      cardViewerStartFileDrag?: (
        payload: string | { relativePath?: string; cardId?: string }
      ) => Promise<{ ok: boolean }>;
      startDuplicateFileScan?: () => Promise<{ ok: true }>;
      onDuplicatesFound?: (cb: () => void) => () => void;
      checkImportDuplicates?: (
        absolutePaths: string[]
      ) => Promise<
        Array<{
          path: string;
          existingCardId: string;
          similarity: number;
          matchKind: 'exact' | 'similar';
          existingCard: import('./services/arcSchema').CardRecord | null;
        }>
      >;
      checkExactDuplicateFile?: (absolutePath: string) => Promise<boolean>;
      probeIncomingFile?: (absolutePath: string) => Promise<{
        format: string;
        width?: number;
        height?: number;
        fileSize?: number;
        fileCreatedAt?: string;
      } | null>;
      scanDuplicatePairs?: (payload?: {
        thresholdPct?: number;
        resetSession?: boolean;
      }) => Promise<{
        pairs: Array<{
          cardIdA: string;
          cardIdB: string;
          similarity: number;
          matchKind: 'exact' | 'similar';
        }>;
        thresholdPct: number;
      }>;
      runDuplicateScan?: (payload?: {
        fromAlert?: boolean;
        thresholdPct?: number;
        resetSession?: boolean;
        scope?: { mode: 'current' | 'all' | 'ids'; libraryIds?: string[] };
      }) => Promise<{
        pairs: Array<{
          cardIdA: string;
          cardIdB: string;
          similarity: number;
          matchKind: 'exact' | 'similar';
          libraryIdA?: string;
          libraryIdB?: string;
          libraryNameA?: string;
          libraryNameB?: string;
          libraryRootA?: string;
          libraryRootB?: string;
          previewAbsA?: string | null;
          previewAbsB?: string | null;
          cardA: import('./services/arcSchema').CardRecord | null;
          cardB: import('./services/arcSchema').CardRecord | null;
          catalogCategories?: import('./services/db').CategoryRecord[];
          catalogTags?: import('./services/db').TagRecord[];
          collectionsA?: import('./services/arcSchema').CollectionRecord[];
          collectionsB?: import('./services/arcSchema').CollectionRecord[];
        }>;
        thresholdPct: number;
        scannedCards: number;
        totalCards: number;
        duplicatesFound: number;
        spaceSavedBytes: number;
        cancelled: boolean;
        busy?: boolean;
      }>;
      cancelDuplicateScan?: () => Promise<{ ok: true }>;
      onDuplicateScanProgress?: (
        cb: (p: {
          scannedCards: number;
          totalCards: number;
          duplicatesFound: number;
          etaMs: number | null;
        }) => void
      ) => () => void;
      duplicateSessionSkipPair?: (
        idAOrPayload: string | { cardIdA: string; cardIdB: string; libraryIdA?: string; libraryIdB?: string },
        idB?: string
      ) => Promise<void>;
      duplicateAddSkippedPair?: (payload: {
        cardIdA: string;
        cardIdB: string;
        libraryIdA?: string;
        libraryIdB?: string;
      }) => Promise<void>;
      duplicateSoftDeleteCard?: (payload: {
        cardId: string;
        libraryId?: string;
        confirmToken: string;
      }) => Promise<{ ok: true }>;
      duplicateResetScanSession?: () => Promise<void>;
      duplicateGetCachedPairs?: () => Promise<
        Array<{
          cardIdA: string;
          cardIdB: string;
          similarity: number;
          matchKind: 'exact' | 'similar';
        }>
      >;
      replaceCardOriginal?: (cardId: string, sourceAbs: string) => Promise<void>;
      mergeDuplicateCards?: (primaryId: string, secondaryId: string, libraryId?: string) => Promise<void>;
      autoImportRescan?: () => Promise<{ ok: true }>;
      autoImportSnapshot?: () => Promise<import('@arc-main-shared/autoImport').AutoImportSnapshot | null>;
      autoImportErrors?: (query: import('@arc-main-shared/autoImport').AutoImportErrorQuery) =>
        Promise<import('@arc-main-shared/autoImport').AutoImportErrorPage>;
      autoImportAction?: (action: import('@arc-main-shared/autoImport').AutoImportAction) =>
        Promise<{ ok: true } | { ok: false; error: string }>;
      onAutoImportChanged?: (cb: () => void) => () => void;
      onAutoImportCardsChanged?: (cb: () => void) => () => void;
      onUpdateAvailable: (cb: (detail: { version: string; releaseDate: string | null }) => void) => () => void;
      onUpdateNotAvailable?: (cb: () => void) => () => void;
      onUpdateDownloadProgress?: (cb: (detail: { percent: number }) => void) => () => void;
      onUpdateDownloaded?: (cb: () => void) => () => void;
      onUpdateError?: (cb: (detail: { message: string }) => void) => () => void;
      onUpdateDownloadCancelled?: (cb: () => void) => () => void;

      aiGetStatus?: () => Promise<import('./services/aiTypes').AiStatus>;
      aiGetIndexStatus?: () => Promise<import('./services/aiTypes').AiIndexStatus>;
      aiDetectHardware?: () => Promise<import('./services/aiTypes').AiHardwareInfo>;
      aiDownloadModel?: (
        ref: string | { role?: string; modelId?: string; tier?: string }
      ) => Promise<{ ok: true; modelId: string; role?: string; tier?: string } | { ok: false; error: string }>;
      aiDownloadLlamaRuntime?: (payload: {
        variant: 'cpu' | 'cuda';
        role?: string;
        tier?: string;
      }) => Promise<{ ok: true; variant: string } | { ok: false; error: string }>;
      aiCancelDownload?: () => Promise<{ ok: true }>;
      aiPauseDownload?: () => Promise<{ ok: true }>;
      aiResumeDownload?: () => Promise<{ ok: true }>;
      aiSearch?: (query: string) => Promise<Array<{ cardId: string; score: number }>>;
      rankTagsSemantic?: (query: string) => Promise<Array<{ tagId: string; score: number }>>;
      aiSearchCards?: (params:
        | string
        | {
            offset?: number;
            limit?: number;
            selectedTagIds?: string[];
            cardIdExact?: string | null;
            libraryScope?: 'all' | 'untagged' | 'trash';
            advancedFilters?: object;
            query: string;
            collectionId?: string | null;
            moodboardCardIds?: string[] | null;
            scopeCardIds?: string[];
          }) => Promise<Array<import('./services/arcSchema').CardRecord & { aiScore?: number }>>;
      colorSearchCards?: (params: {
        offset?: number;
        limit?: number;
        hex: string;
        accuracy?: number;
        libraryScope?: 'all' | 'untagged' | 'trash';
        selectedTagIds?: string[];
        cardIdExact?: string | null;
        collectionId?: string | null;
        moodboardCardIds?: string[] | null;
        advancedFilters?: GalleryAdvancedFilters;
        sort?: GallerySortState;
        scopeCardIds?: string[];
      }) => Promise<import('./services/arcSchema').CardRecord[]>;
      aiSimilarStageFile?: (
        sourcePath: string
      ) => Promise<{ ok: true; stagedPath: string } | { ok: false; error: string }>;
      aiSimilarSearchCards?: (params: {
        offset?: number;
        limit?: number;
        cardId?: string | null;
        imagePath?: string | null;
        crop?: { x: number; y: number; w: number; h: number };
        libraryScope?: 'all' | 'untagged' | 'trash';
        selectedTagIds?: string[];
        cardIdExact?: string | null;
        collectionId?: string | null;
        moodboardCardIds?: string[] | null;
        advancedFilters?: GalleryAdvancedFilters;
        sort?: GallerySortState;
        scopeCardIds?: string[];
      }) => Promise<import('./services/arcSchema').CardRecord[]>;
      aiReindex?: () => Promise<{ ok: true }>;
      aiPauseIndex?: () => Promise<{ ok: true }>;
      aiResumeIndex?: () => Promise<{ ok: true }>;
      aiSuggestTags?: (cardId: string) => Promise<
        | {
            ok: true;
            cardId: string;
            candidates: string[];
            matched: Array<{
              tagId: string;
              name: string;
              score: number;
              via: 'exact' | 'embedding' | 'created' | 'wd';
            }>;
            tagIds: string[];
            createdCount: number;
              sources: { primary: 'ok' | 'empty' | 'error'; wd: 'ok' | 'empty' | 'error' | 'disabled'; matching: 'ok' | 'error' };
              warnings: string[];
              ambiguous: string[];
            proposedNew: string[];
          }
        | { ok: false; error: string }
      >;
      onAutoTagApplied?: (
        cb: (detail: { cards: number; tags: number; created: number }) => void
      ) => () => void;
      aiSetEnabled?: (payload: Record<string, unknown>) => Promise<import('./services/aiTypes').AiStatus>;
      aiDeleteModel?: (
        ref: string | { role?: string; modelId?: string; tier?: string }
      ) => Promise<import('./services/aiTypes').AiStatus>;
      aiUpdateModel?: (
        ref: string | { role?: string; modelId?: string; tier?: string }
      ) => Promise<{ ok: true; modelId: string; role?: string; tier?: string } | { ok: false; error: string }>;
      aiTestModel?: (
        ref: string | { role?: string; modelId?: string; tier?: string }
      ) => Promise<{ ok: boolean; message: string; vectorDim?: number }>;
      aiSetActiveModel?: (
        ref: string | { role?: string; modelId?: string; tier?: string }
      ) => Promise<import('./services/aiTypes').AiStatus>;
      onAiDownloadProgress?: (cb: (detail: {
        role?: string;
        modelId?: string;
        tier?: string;
        percent: number;
        bytesReceived?: number;
        bytesTotal?: number;
        phase?: 'runtime' | 'model' | 'finalize';
      }) => void) => () => void;
      onAiDownloadComplete?: (cb: (detail: { role?: string; tier?: string }) => void) => () => void;
      onAiIndexProgress?: (cb: (detail: {
        done: number;
        total: number;
        running?: boolean;
        currentCardId?: string | null;
        currentCardProgress?: number | null;
        stage?: 'embeddings' | 'captions' | 'tags' | 'art' | 'art-vectors' | null;
      }) => void) => () => void;
      onAiIndexComplete?: (cb: (detail: { indexed: number; total: number }) => void) => () => void;
      onAiError?: (cb: (detail: { message: string; fallback?: boolean }) => void) => () => void;
      onAiIndexLog?: (
        cb: (detail: {
          level: 'log' | 'warn' | 'error';
          message: string;
          detail: Record<string, unknown> | null;
          at: number;
        }) => void
      ) => () => void;
      signalLoadingSplashReady?: () => Promise<{ ok: boolean }>;
      onLoadingProgress?: (
        cb: (payload: { percent: number; phaseText: string; version: string }) => void
      ) => () => void;
      onLoadingFadeOut?: (cb: () => void) => () => void;
      signalLoadingFadeComplete?: () => void;
      reportLoadingBootstrapProgress?: (percent: number, phaseText: string) => Promise<{ ok: boolean }>;
      reportLoadingBootstrapComplete?: () => Promise<{ ok: boolean }>;
    };
  }
}
