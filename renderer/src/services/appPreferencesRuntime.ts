import {
  coerceAppPreferences,
  defaultAppPreferences,
  getAppPreferences,
  setAppPreferences,
  sanitizeJoyCaptionExtraIds,
  sanitizeJoyCaptionLengthLevel,
  sanitizeJoyCaptionType,
  type AppPreferencesV1,
  type OnboardingSetupStep,
  type GalleryCollectionsSortMode,
  type ScreenshotFormat,
  type UiThemePreference,
  sanitizeTrashRetentionDays
} from './appPreferences';
import { mergeMcpToolsEnabled } from '@arc-main-shared/mcpToolCatalog';
import { sanitizeDetailCardTemplate } from '@arc-main-shared/detailCardTemplate';

let cache: AppPreferencesV1 | null = null;
let initPromise: Promise<AppPreferencesV1> | null = null;
let writeChain: Promise<AppPreferencesV1> = Promise.resolve(defaultAppPreferences());
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

function sanitizeScreenshotFormat(raw: unknown): ScreenshotFormat {
  if (raw === 'png' || raw === 'jpg' || raw === 'webp') return raw;
  return 'webp';
}

function sanitizeGalleryCollectionsSortMode(raw: unknown): GalleryCollectionsSortMode {
  if (raw === 'count' || raw === 'random') return raw;
  return 'chrono';
}

function sanitizeUiTheme(raw: unknown): UiThemePreference {
  if (raw === 'light' || raw === 'system') return raw;
  return 'dark';
}

function sanitizeOnboardingSetupStep(raw: unknown): OnboardingSetupStep {
  if (raw === 1 || raw === 2) return raw;
  return 0;
}

function sanitizeOnboardingTourStep(raw: unknown, maxStep = 16): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const n = Math.round(raw);
  return Math.max(0, Math.min(maxStep, n));
}

function normalizePatch(patch: Partial<AppPreferencesV1>, current: AppPreferencesV1): Partial<AppPreferencesV1> {
  const next: Partial<AppPreferencesV1> = {};

  if ('launchAtLogin' in patch && typeof patch.launchAtLogin === 'boolean') {
    next.launchAtLogin = patch.launchAtLogin;
    if (!patch.launchAtLogin) {
      next.launchAtLoginHidden = false;
    }
  }
  if ('launchAtLoginHidden' in patch && typeof patch.launchAtLoginHidden === 'boolean') {
    next.launchAtLoginHidden = patch.launchAtLoginHidden;
  }
  if ('closeToTrayOnWindowClose' in patch && typeof patch.closeToTrayOnWindowClose === 'boolean') {
    next.closeToTrayOnWindowClose = patch.closeToTrayOnWindowClose;
  }
  if ('importSourceFilesAction' in patch) {
    next.importSourceFilesAction = patch.importSourceFilesAction;
  }
  if ('deleteCardsUseTrash' in patch && typeof patch.deleteCardsUseTrash === 'boolean') {
    next.deleteCardsUseTrash = patch.deleteCardsUseTrash;
  }
  if ('confirmCardDeletion' in patch && typeof patch.confirmCardDeletion === 'boolean') {
    next.confirmCardDeletion = patch.confirmCardDeletion;
  }
  if ('trashRetentionDays' in patch) {
    next.trashRetentionDays = sanitizeTrashRetentionDays(patch.trashRetentionDays);
  }
  if ('screenshotsEnabled' in patch && typeof patch.screenshotsEnabled === 'boolean') {
    next.screenshotsEnabled = patch.screenshotsEnabled;
  }
  if ('screenshotFormat' in patch) {
    next.screenshotFormat = sanitizeScreenshotFormat(patch.screenshotFormat);
  }
  if ('screenshotAskSaveLocation' in patch && typeof patch.screenshotAskSaveLocation === 'boolean') {
    next.screenshotAskSaveLocation = patch.screenshotAskSaveLocation;
  }
  if ('screenshotRetina2x' in patch && typeof patch.screenshotRetina2x === 'boolean') {
    next.screenshotRetina2x = patch.screenshotRetina2x;
  }
  if ('notifyScreenshotSaved' in patch && typeof patch.notifyScreenshotSaved === 'boolean') {
    next.notifyScreenshotSaved = patch.notifyScreenshotSaved;
  }
  if ('notifyDuplicatesFound' in patch && typeof patch.notifyDuplicatesFound === 'boolean') {
    next.notifyDuplicatesFound = patch.notifyDuplicatesFound;
  }
  if ('notifyAutoImport' in patch && typeof patch.notifyAutoImport === 'boolean') {
    next.notifyAutoImport = patch.notifyAutoImport;
  }
  if ('notifyFilesAdded' in patch && typeof patch.notifyFilesAdded === 'boolean') {
    next.notifyFilesAdded = patch.notifyFilesAdded;
  }
  if ('notifySoundEnabled' in patch && typeof patch.notifySoundEnabled === 'boolean') {
    next.notifySoundEnabled = patch.notifySoundEnabled;
  }
  if ('autoImportEnabled' in patch && typeof patch.autoImportEnabled === 'boolean') {
    next.autoImportEnabled = patch.autoImportEnabled;
  }
  if ('autoImportFolderPath' in patch) {
    if (typeof patch.autoImportFolderPath === 'string' && patch.autoImportFolderPath.trim()) {
      next.autoImportFolderPath = patch.autoImportFolderPath.trim();
    } else {
      next.autoImportFolderPath = null;
    }
  }
  if ('autoImportSourceFilesAction' in patch) {
    next.autoImportSourceFilesAction = patch.autoImportSourceFilesAction === 'trash' ? 'trash' : 'ask';
  }
  if ('autoImportByLibraryId' in patch && patch.autoImportByLibraryId && typeof patch.autoImportByLibraryId === 'object') {
    next.autoImportByLibraryId = { ...patch.autoImportByLibraryId };
  }
  if ('importApiEnabled' in patch && typeof patch.importApiEnabled === 'boolean') {
    next.importApiEnabled = patch.importApiEnabled;
  }
  if ('importApiPrefixEnabled' in patch && typeof patch.importApiPrefixEnabled === 'boolean') {
    next.importApiPrefixEnabled = patch.importApiPrefixEnabled;
  }
  if ('importApiPrefixText' in patch) {
    next.importApiPrefixText =
      typeof patch.importApiPrefixText === 'string' ? patch.importApiPrefixText.trim().slice(0, 64) : '';
  }
  if ('localApiSecret' in patch && typeof patch.localApiSecret === 'string') {
    next.localApiSecret = patch.localApiSecret;
  }
  if ('mcpApiSecret' in patch && typeof patch.mcpApiSecret === 'string') {
    next.mcpApiSecret = patch.mcpApiSecret;
  }
  if ('mcpServerEnabled' in patch && typeof patch.mcpServerEnabled === 'boolean') {
    next.mcpServerEnabled = patch.mcpServerEnabled;
  }
  if ('mcpToolsEnabled' in patch && patch.mcpToolsEnabled && typeof patch.mcpToolsEnabled === 'object') {
    next.mcpToolsEnabled = mergeMcpToolsEnabled(current.mcpToolsEnabled, patch.mcpToolsEnabled);
  }
  if ('aiSemanticSearchEnabled' in patch && typeof patch.aiSemanticSearchEnabled === 'boolean') {
    next.aiSemanticSearchEnabled = patch.aiSemanticSearchEnabled;
    next.aiSearchEnabled = patch.aiSemanticSearchEnabled;
  }
  if ('aiSearchEnabled' in patch && typeof patch.aiSearchEnabled === 'boolean') {
    next.aiSearchEnabled = patch.aiSearchEnabled;
    next.aiSemanticSearchEnabled = patch.aiSearchEnabled;
  }
  if ('aiSearchModelId' in patch) {
    if (
      patch.aiSearchModelId === 'siglip2-base-patch16-224' ||
      patch.aiSearchModelId === 'qwen3-vl-embedding-2b' ||
      patch.aiSearchModelId === 'qwen3-vl-embedding-8b'
    ) {
      next.aiSearchModelId = patch.aiSearchModelId;
    }
  }
  if ('aiCaptionEnabled' in patch && typeof patch.aiCaptionEnabled === 'boolean') {
    next.aiCaptionEnabled = patch.aiCaptionEnabled;
  }
  if ('aiModelTier' in patch) {
    if (patch.aiModelTier === 'light') {
      next.aiModelTier = 'light';
      next.aiSearchModelId = 'siglip2-base-patch16-224';
    } else if (patch.aiModelTier === 'heavy') {
      next.aiModelTier = 'heavy';
    } else if (patch.aiModelTier === 'medium') {
      // Legacy "medium" = Qwen 2B search model (not JoyCaption).
      next.aiModelTier = 'heavy';
      next.aiSearchModelId = 'qwen3-vl-embedding-2b';
    }
  }
  if ('aiThreads' in patch && typeof patch.aiThreads === 'number') {
    next.aiThreads = Math.max(1, Math.min(32, Math.round(patch.aiThreads)));
  }
  if ('aiGpuLayers' in patch && typeof patch.aiGpuLayers === 'number') {
    next.aiGpuLayers = Math.max(0, Math.min(128, Math.round(patch.aiGpuLayers)));
  }
  if ('aiMaxRamMb' in patch && typeof patch.aiMaxRamMb === 'number') {
    next.aiMaxRamMb = Math.max(512, Math.min(65536, Math.round(patch.aiMaxRamMb)));
  }
  if ('aiResourcePreset' in patch && typeof patch.aiResourcePreset === 'number') {
    next.aiResourcePreset = Math.max(10, Math.min(100, Math.round(patch.aiResourcePreset)));
  }
  if ('aiSearchStrictness' in patch && typeof patch.aiSearchStrictness === 'number') {
    next.aiSearchStrictness = Math.max(0, Math.min(100, Math.round(patch.aiSearchStrictness / 5) * 5));
  }
  if ('aiRerankerEnabled' in patch && typeof patch.aiRerankerEnabled === 'boolean') {
    next.aiRerankerEnabled = patch.aiRerankerEnabled;
  }
  if (typeof patch.aiAutoTagQwen === 'boolean') next.aiAutoTagQwen = patch.aiAutoTagQwen;
  if (typeof patch.aiAutoTagWd === 'boolean') next.aiAutoTagWd = patch.aiAutoTagWd;
  if ('aiAutoTagEnabled' in patch && typeof patch.aiAutoTagEnabled === 'boolean') {
    next.aiAutoTagEnabled = patch.aiAutoTagEnabled;
  }
  if ('aiAutoTagModelInstalled' in patch && typeof patch.aiAutoTagModelInstalled === 'boolean') {
    next.aiAutoTagModelInstalled = patch.aiAutoTagModelInstalled;
  }
  if ('aiAutoTagProductV2' in patch && typeof patch.aiAutoTagProductV2 === 'boolean') {
    next.aiAutoTagProductV2 = patch.aiAutoTagProductV2;
  }
  if ('aiAutoTagVolume' in patch && typeof patch.aiAutoTagVolume === 'number') {
    next.aiAutoTagVolume = Math.max(0, Math.min(100, Math.round(patch.aiAutoTagVolume / 5) * 5));
  }
  if ('aiAutoTagPrecision' in patch && typeof patch.aiAutoTagPrecision === 'number') {
    next.aiAutoTagPrecision = Math.max(0, Math.min(100, Math.round(patch.aiAutoTagPrecision / 5) * 5));
  }
  if ('aiAutoTagCatalogMode' in patch) {
    next.aiAutoTagCatalogMode = patch.aiAutoTagCatalogMode === 'reuse_create' ? 'reuse_create' : 'reuse';
  }
  if ('aiAutoTagOnImport' in patch && typeof patch.aiAutoTagOnImport === 'boolean') {
    next.aiAutoTagOnImport = patch.aiAutoTagOnImport;
  }
  if ('aiVideoCaptionOnImport' in patch && typeof patch.aiVideoCaptionOnImport === 'boolean') {
    next.aiVideoCaptionOnImport = patch.aiVideoCaptionOnImport;
  }
  if ('aiCaptionType' in patch) {
    next.aiCaptionType = sanitizeJoyCaptionType(patch.aiCaptionType);
  }
  if ('aiCaptionLengthLevel' in patch) {
    next.aiCaptionLengthLevel = sanitizeJoyCaptionLengthLevel(patch.aiCaptionLengthLevel);
  }
  if ('aiCaptionExtraIds' in patch) {
    next.aiCaptionExtraIds = sanitizeJoyCaptionExtraIds(patch.aiCaptionExtraIds);
  }
  if ('galleryCollectionsStripEnabled' in patch && typeof patch.galleryCollectionsStripEnabled === 'boolean') {
    next.galleryCollectionsStripEnabled = patch.galleryCollectionsStripEnabled;
  }
  if ('galleryCollectionsSortMode' in patch) {
    next.galleryCollectionsSortMode = sanitizeGalleryCollectionsSortMode(patch.galleryCollectionsSortMode);
  }
  if ('uiTheme' in patch) {
    next.uiTheme = sanitizeUiTheme(patch.uiTheme);
  }
  if ('onboardingSetupCompleted' in patch && typeof patch.onboardingSetupCompleted === 'boolean') {
    next.onboardingSetupCompleted = patch.onboardingSetupCompleted;
  }
  if ('onboardingSetupStep' in patch) {
    next.onboardingSetupStep = sanitizeOnboardingSetupStep(patch.onboardingSetupStep);
  }
  if ('onboardingTourCompleted' in patch && typeof patch.onboardingTourCompleted === 'boolean') {
    next.onboardingTourCompleted = patch.onboardingTourCompleted;
  }
  if ('onboardingTourStep' in patch) {
    next.onboardingTourStep = sanitizeOnboardingTourStep(patch.onboardingTourStep);
  }
  if ('onboardingRestTourPending' in patch && typeof patch.onboardingRestTourPending === 'boolean') {
    next.onboardingRestTourPending = patch.onboardingRestTourPending;
  }
  if ('onboardingRestTourOfferDismissed' in patch && typeof patch.onboardingRestTourOfferDismissed === 'boolean') {
    next.onboardingRestTourOfferDismissed = patch.onboardingRestTourOfferDismissed;
  }
  if ('onboardingRestTourStarted' in patch && typeof patch.onboardingRestTourStarted === 'boolean') {
    next.onboardingRestTourStarted = patch.onboardingRestTourStarted;
  }
  if ('videoAutoplay' in patch && typeof patch.videoAutoplay === 'boolean') {
    next.videoAutoplay = patch.videoAutoplay;
  }
  if ('detailCardTemplate' in patch) {
    next.detailCardTemplate = sanitizeDetailCardTemplate(patch.detailCardTemplate);
  }

  return next;
}

function applyPatchLocal(current: AppPreferencesV1, patch: Partial<AppPreferencesV1>): AppPreferencesV1 {
  const next: AppPreferencesV1 = { ...current, version: 1 };

  if ('launchAtLogin' in patch && typeof patch.launchAtLogin === 'boolean') {
    next.launchAtLogin = patch.launchAtLogin;
    if (!patch.launchAtLogin) {
      next.launchAtLoginHidden = false;
    }
  }
  if ('launchAtLoginHidden' in patch && typeof patch.launchAtLoginHidden === 'boolean') {
    next.launchAtLoginHidden = patch.launchAtLoginHidden;
  }
  if ('closeToTrayOnWindowClose' in patch && typeof patch.closeToTrayOnWindowClose === 'boolean') {
    next.closeToTrayOnWindowClose = patch.closeToTrayOnWindowClose;
  }
  if ('importSourceFilesAction' in patch) {
    next.importSourceFilesAction = patch.importSourceFilesAction === 'trash' ? 'trash' : 'ask';
  }
  if ('deleteCardsUseTrash' in patch && typeof patch.deleteCardsUseTrash === 'boolean') {
    next.deleteCardsUseTrash = patch.deleteCardsUseTrash;
  }
  if ('confirmCardDeletion' in patch && typeof patch.confirmCardDeletion === 'boolean') {
    next.confirmCardDeletion = patch.confirmCardDeletion;
  }
  if ('trashRetentionDays' in patch) {
    next.trashRetentionDays = sanitizeTrashRetentionDays(patch.trashRetentionDays);
  }
  if ('screenshotsEnabled' in patch && typeof patch.screenshotsEnabled === 'boolean') {
    next.screenshotsEnabled = patch.screenshotsEnabled;
  }
  if ('screenshotFormat' in patch) {
    next.screenshotFormat = sanitizeScreenshotFormat(patch.screenshotFormat);
  }
  if ('screenshotAskSaveLocation' in patch && typeof patch.screenshotAskSaveLocation === 'boolean') {
    next.screenshotAskSaveLocation = patch.screenshotAskSaveLocation;
  }
  if ('screenshotRetina2x' in patch && typeof patch.screenshotRetina2x === 'boolean') {
    next.screenshotRetina2x = patch.screenshotRetina2x;
  }
  if ('notifyScreenshotSaved' in patch && typeof patch.notifyScreenshotSaved === 'boolean') {
    next.notifyScreenshotSaved = patch.notifyScreenshotSaved;
  }
  if ('notifyDuplicatesFound' in patch && typeof patch.notifyDuplicatesFound === 'boolean') {
    next.notifyDuplicatesFound = patch.notifyDuplicatesFound;
  }
  if ('notifyAutoImport' in patch && typeof patch.notifyAutoImport === 'boolean') {
    next.notifyAutoImport = patch.notifyAutoImport;
  }
  if ('notifyFilesAdded' in patch && typeof patch.notifyFilesAdded === 'boolean') {
    next.notifyFilesAdded = patch.notifyFilesAdded;
  }
  if ('notifySoundEnabled' in patch && typeof patch.notifySoundEnabled === 'boolean') {
    next.notifySoundEnabled = patch.notifySoundEnabled;
  }
  if ('autoImportEnabled' in patch && typeof patch.autoImportEnabled === 'boolean') {
    next.autoImportEnabled = patch.autoImportEnabled;
  }
  if ('autoImportFolderPath' in patch) {
    if (typeof patch.autoImportFolderPath === 'string' && patch.autoImportFolderPath.trim()) {
      next.autoImportFolderPath = patch.autoImportFolderPath.trim();
    } else {
      next.autoImportFolderPath = null;
    }
  }
  if ('autoImportSourceFilesAction' in patch) {
    next.autoImportSourceFilesAction = patch.autoImportSourceFilesAction === 'trash' ? 'trash' : 'ask';
  }
  if ('autoImportByLibraryId' in patch && patch.autoImportByLibraryId && typeof patch.autoImportByLibraryId === 'object') {
    next.autoImportByLibraryId = { ...patch.autoImportByLibraryId };
  }
  if ('importApiEnabled' in patch && typeof patch.importApiEnabled === 'boolean') {
    next.importApiEnabled = patch.importApiEnabled;
  }
  if ('importApiPrefixEnabled' in patch && typeof patch.importApiPrefixEnabled === 'boolean') {
    next.importApiPrefixEnabled = patch.importApiPrefixEnabled;
  }
  if ('importApiPrefixText' in patch) {
    next.importApiPrefixText =
      typeof patch.importApiPrefixText === 'string' ? patch.importApiPrefixText.trim().slice(0, 64) : '';
  }
  if ('localApiSecret' in patch && typeof patch.localApiSecret === 'string') {
    next.localApiSecret = patch.localApiSecret;
  }
  if ('mcpApiSecret' in patch && typeof patch.mcpApiSecret === 'string') {
    next.mcpApiSecret = patch.mcpApiSecret;
  }
  if ('mcpServerEnabled' in patch && typeof patch.mcpServerEnabled === 'boolean') {
    next.mcpServerEnabled = patch.mcpServerEnabled;
  }
  if ('mcpToolsEnabled' in patch && patch.mcpToolsEnabled && typeof patch.mcpToolsEnabled === 'object') {
    next.mcpToolsEnabled = mergeMcpToolsEnabled(current.mcpToolsEnabled, patch.mcpToolsEnabled);
  }
  if ('aiSemanticSearchEnabled' in patch && typeof patch.aiSemanticSearchEnabled === 'boolean') {
    next.aiSemanticSearchEnabled = patch.aiSemanticSearchEnabled;
    next.aiSearchEnabled = patch.aiSemanticSearchEnabled;
  }
  if ('aiSearchEnabled' in patch && typeof patch.aiSearchEnabled === 'boolean') {
    next.aiSearchEnabled = patch.aiSearchEnabled;
    next.aiSemanticSearchEnabled = patch.aiSearchEnabled;
  }
  if ('aiSearchModelId' in patch) {
    if (
      patch.aiSearchModelId === 'siglip2-base-patch16-224' ||
      patch.aiSearchModelId === 'qwen3-vl-embedding-2b' ||
      patch.aiSearchModelId === 'qwen3-vl-embedding-8b'
    ) {
      next.aiSearchModelId = patch.aiSearchModelId;
    }
  }
  if ('aiCaptionEnabled' in patch && typeof patch.aiCaptionEnabled === 'boolean') {
    next.aiCaptionEnabled = patch.aiCaptionEnabled;
  }
  if ('aiModelTier' in patch) {
    if (patch.aiModelTier === 'light') {
      next.aiModelTier = 'light';
      next.aiSearchModelId = 'siglip2-base-patch16-224';
    } else if (patch.aiModelTier === 'heavy') {
      next.aiModelTier = 'heavy';
    } else if (patch.aiModelTier === 'medium') {
      // Legacy "medium" = Qwen 2B search model (not JoyCaption).
      next.aiModelTier = 'heavy';
      next.aiSearchModelId = 'qwen3-vl-embedding-2b';
    }
  }
  if ('aiThreads' in patch && typeof patch.aiThreads === 'number') {
    next.aiThreads = Math.max(1, Math.min(32, Math.round(patch.aiThreads)));
  }
  if ('aiGpuLayers' in patch && typeof patch.aiGpuLayers === 'number') {
    next.aiGpuLayers = Math.max(0, Math.min(128, Math.round(patch.aiGpuLayers)));
  }
  if ('aiMaxRamMb' in patch && typeof patch.aiMaxRamMb === 'number') {
    next.aiMaxRamMb = Math.max(512, Math.min(65536, Math.round(patch.aiMaxRamMb)));
  }
  if ('aiResourcePreset' in patch && typeof patch.aiResourcePreset === 'number') {
    next.aiResourcePreset = Math.max(10, Math.min(100, Math.round(patch.aiResourcePreset)));
  }
  if ('aiSearchStrictness' in patch && typeof patch.aiSearchStrictness === 'number') {
    next.aiSearchStrictness = Math.max(0, Math.min(100, Math.round(patch.aiSearchStrictness / 5) * 5));
  }
  if ('aiRerankerEnabled' in patch && typeof patch.aiRerankerEnabled === 'boolean') {
    next.aiRerankerEnabled = patch.aiRerankerEnabled;
  }
  if (typeof patch.aiAutoTagQwen === 'boolean') next.aiAutoTagQwen = patch.aiAutoTagQwen;
  if (typeof patch.aiAutoTagWd === 'boolean') next.aiAutoTagWd = patch.aiAutoTagWd;
  if ('aiAutoTagEnabled' in patch && typeof patch.aiAutoTagEnabled === 'boolean') {
    next.aiAutoTagEnabled = patch.aiAutoTagEnabled;
  }
  if ('aiAutoTagModelInstalled' in patch && typeof patch.aiAutoTagModelInstalled === 'boolean') {
    next.aiAutoTagModelInstalled = patch.aiAutoTagModelInstalled;
  }
  if ('aiAutoTagProductV2' in patch && typeof patch.aiAutoTagProductV2 === 'boolean') {
    next.aiAutoTagProductV2 = patch.aiAutoTagProductV2;
  }
  if ('aiAutoTagVolume' in patch && typeof patch.aiAutoTagVolume === 'number') {
    next.aiAutoTagVolume = Math.max(0, Math.min(100, Math.round(patch.aiAutoTagVolume / 5) * 5));
  }
  if ('aiAutoTagPrecision' in patch && typeof patch.aiAutoTagPrecision === 'number') {
    next.aiAutoTagPrecision = Math.max(0, Math.min(100, Math.round(patch.aiAutoTagPrecision / 5) * 5));
  }
  if ('aiAutoTagCatalogMode' in patch) {
    next.aiAutoTagCatalogMode = patch.aiAutoTagCatalogMode === 'reuse_create' ? 'reuse_create' : 'reuse';
  }
  if ('aiAutoTagOnImport' in patch && typeof patch.aiAutoTagOnImport === 'boolean') {
    next.aiAutoTagOnImport = patch.aiAutoTagOnImport;
  }
  if ('aiVideoCaptionOnImport' in patch && typeof patch.aiVideoCaptionOnImport === 'boolean') {
    next.aiVideoCaptionOnImport = patch.aiVideoCaptionOnImport;
  }
  if ('aiCaptionType' in patch) {
    next.aiCaptionType = sanitizeJoyCaptionType(patch.aiCaptionType);
  }
  if ('aiCaptionLengthLevel' in patch) {
    next.aiCaptionLengthLevel = sanitizeJoyCaptionLengthLevel(patch.aiCaptionLengthLevel);
  }
  if ('aiCaptionExtraIds' in patch) {
    next.aiCaptionExtraIds = sanitizeJoyCaptionExtraIds(patch.aiCaptionExtraIds);
  }
  if ('galleryCollectionsStripEnabled' in patch && typeof patch.galleryCollectionsStripEnabled === 'boolean') {
    next.galleryCollectionsStripEnabled = patch.galleryCollectionsStripEnabled;
  }
  if ('galleryCollectionsSortMode' in patch) {
    next.galleryCollectionsSortMode = sanitizeGalleryCollectionsSortMode(patch.galleryCollectionsSortMode);
  }
  if ('uiTheme' in patch) {
    next.uiTheme = sanitizeUiTheme(patch.uiTheme);
  }
  if ('onboardingSetupCompleted' in patch && typeof patch.onboardingSetupCompleted === 'boolean') {
    next.onboardingSetupCompleted = patch.onboardingSetupCompleted;
  }
  if ('onboardingSetupStep' in patch) {
    next.onboardingSetupStep = sanitizeOnboardingSetupStep(patch.onboardingSetupStep);
  }
  if ('onboardingTourCompleted' in patch && typeof patch.onboardingTourCompleted === 'boolean') {
    next.onboardingTourCompleted = patch.onboardingTourCompleted;
  }
  if ('onboardingTourStep' in patch) {
    next.onboardingTourStep = sanitizeOnboardingTourStep(patch.onboardingTourStep);
  }
  if ('onboardingRestTourPending' in patch && typeof patch.onboardingRestTourPending === 'boolean') {
    next.onboardingRestTourPending = patch.onboardingRestTourPending;
  }
  if ('onboardingRestTourOfferDismissed' in patch && typeof patch.onboardingRestTourOfferDismissed === 'boolean') {
    next.onboardingRestTourOfferDismissed = patch.onboardingRestTourOfferDismissed;
  }
  if ('onboardingRestTourStarted' in patch && typeof patch.onboardingRestTourStarted === 'boolean') {
    next.onboardingRestTourStarted = patch.onboardingRestTourStarted;
  }
  if ('videoAutoplay' in patch && typeof patch.videoAutoplay === 'boolean') {
    next.videoAutoplay = patch.videoAutoplay;
  }
  if ('detailCardTemplate' in patch) {
    next.detailCardTemplate = sanitizeDetailCardTemplate(patch.detailCardTemplate);
  }

  if (!next.launchAtLogin) {
    next.launchAtLoginHidden = false;
  }

  return next;
}

export function applyAppPreferencesPatch(
  current: AppPreferencesV1,
  patch: Partial<AppPreferencesV1>
): AppPreferencesV1 {
  return applyPatchLocal(current, patch);
}

export async function initAppPreferencesRuntime(): Promise<AppPreferencesV1> {
  if (cache) return cache;
  if (!initPromise) {
    initPromise = getAppPreferences()
      .then((loaded) => {
        cache = coerceAppPreferences(loaded);
        notify();
        return cache;
      })
      .catch(() => {
        cache = defaultAppPreferences();
        notify();
        return cache;
      });
  }
  return initPromise;
}

export function isAppPreferencesCacheReady(): boolean {
  return cache !== null;
}

export function getAppPreferencesSync(): AppPreferencesV1 {
  return cache ? coerceAppPreferences(cache) : defaultAppPreferences();
}

export async function patchAppPreferences(patch: Partial<AppPreferencesV1>): Promise<AppPreferencesV1> {
  const normalized = normalizePatch(patch, getAppPreferencesSync());
  if (Object.keys(normalized).length === 0) {
    return getAppPreferencesSync();
  }

  const previous = getAppPreferencesSync();
  const optimistic = applyPatchLocal(previous, normalized);
  cache = optimistic;
  notify();

  const captionKeys = ['aiCaptionType', 'aiCaptionLengthLevel', 'aiCaptionExtraIds'] as const;
  const touchesCaption = captionKeys.some((key) => key in normalized);

  const run = async (): Promise<AppPreferencesV1> => {
    try {
      const cacheNow = getAppPreferencesSync();
      // Если патч трогает JoyCaption — на момент записи подставляем актуальные
      // type/length/extras из кэша (не устаревший снимок из очереди writeChain).
      const toSend: Partial<AppPreferencesV1> = touchesCaption
        ? {
            ...normalized,
            aiCaptionType: cacheNow.aiCaptionType,
            aiCaptionLengthLevel: cacheNow.aiCaptionLengthLevel,
            aiCaptionExtraIds: cacheNow.aiCaptionExtraIds
          }
        : normalized;

      const remote = await setAppPreferences(toSend);
      const cacheAfter = getAppPreferencesSync();
      const merged = touchesCaption
        ? {
            ...remote,
            ...toSend,
            aiCaptionType: cacheAfter.aiCaptionType,
            aiCaptionLengthLevel: cacheAfter.aiCaptionLengthLevel,
            aiCaptionExtraIds: cacheAfter.aiCaptionExtraIds
          }
        : { ...remote, ...normalized };
      // Empty secret in patch means "regenerate on main" — keep the value main returned.
      if ('mcpApiSecret' in normalized && normalized.mcpApiSecret === '') {
        merged.mcpApiSecret = remote.mcpApiSecret;
      }
      if ('localApiSecret' in normalized && normalized.localApiSecret === '') {
        merged.localApiSecret = remote.localApiSecret;
      }
      const next = coerceAppPreferences(merged);
      cache = next;
      notify();
      return next;
    } catch {
      // Откат только ключей этого патча — не затираем более новые optimistic prefs.
      const now = getAppPreferencesSync();
      const rolled: AppPreferencesV1 = { ...now };
      for (const key of Object.keys(normalized) as (keyof AppPreferencesV1)[]) {
        (rolled as Record<string, unknown>)[key as string] = (previous as Record<string, unknown>)[
          key as string
        ];
      }
      if (touchesCaption) {
        rolled.aiCaptionType = previous.aiCaptionType;
        rolled.aiCaptionLengthLevel = previous.aiCaptionLengthLevel;
        rolled.aiCaptionExtraIds = previous.aiCaptionExtraIds;
      }
      cache = coerceAppPreferences(rolled);
      notify();
      return cache;
    }
  };

  writeChain = writeChain.then(run, run);
  return writeChain;
}

export function subscribeAppPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
