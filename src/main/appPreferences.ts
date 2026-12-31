import { arcIpc } from './arcIpc';
import { app, safeStorage } from 'electron';
import { randomBytes } from 'crypto';
import fs from 'fs';
import { mkdir, rename, unlink, writeFile } from 'fs/promises';
import path from 'path';

import { applyLaunchAtLogin, shouldStartHiddenInTrayFromLaunch } from './launchAtLogin';
import { registerScreenshotShortcut } from './screenshotShortcut';
import {
  defaultMcpToolsEnabled,
  mergeMcpToolsEnabled,
  sanitizeMcpToolsEnabled,
  type McpToolsEnabledMap
} from './shared/mcpToolCatalog';
import {
  sanitizeJoyCaptionExtraIds,
  sanitizeJoyCaptionLengthLevel,
  sanitizeJoyCaptionType,
  type JoyCaptionExtraId,
  type JoyCaptionLengthLevel,
  type JoyCaptionTypeId
} from './ai/joyCaptionPrompt';
import type { SearchModelId } from './ai/types';
import { isSearchModelId } from './ai/types';
import { sanitizeTrashRetentionDays, type TrashRetentionDays } from './storage/trashRetention';
import {
  defaultDetailCardTemplate,
  sanitizeDetailCardTemplate,
  type DetailCardTemplateV1
} from './shared/detailCardTemplate';

export type { TrashRetentionDays };

export type ImportSourceFilesAction = 'ask' | 'trash';
export type ScreenshotFormat = 'png' | 'jpg' | 'webp';
/** @deprecated Prefer aiSearchModelId + aiCaptionEnabled */
export type AiModelTier = 'light' | 'heavy';
export type GalleryCollectionsSortMode = 'chrono' | 'count' | 'random';
export type UiThemePreference = 'dark' | 'light' | 'system';
export type { JoyCaptionTypeId, JoyCaptionExtraId, JoyCaptionLengthLevel };
export type { SearchModelId };

export type AutoImportLibrarySettings = {
  enabled: boolean;
  folderPath: string | null;
  sourceFilesAction: ImportSourceFilesAction;
};

export type OnboardingSetupStep = 0 | 1 | 2;

export type OnboardingTourStep = number;

export type AppPreferencesV1 = {
  version: 1;
  onboardingSetupCompleted: boolean;
  onboardingSetupStep: OnboardingSetupStep;
  onboardingTourCompleted: boolean;
  onboardingTourStep: OnboardingTourStep;
  onboardingRestTourPending: boolean;
  onboardingRestTourOfferDismissed: boolean;
  onboardingRestTourStarted: boolean;
  launchAtLogin: boolean;
  launchAtLoginHidden: boolean;
  closeToTrayOnWindowClose: boolean;
  importSourceFilesAction: ImportSourceFilesAction;
  deleteCardsUseTrash: boolean;
  confirmCardDeletion: boolean;
  /** Days to keep soft-deleted cards; 0 = never auto-purge. */
  trashRetentionDays: TrashRetentionDays;
  screenshotsEnabled: boolean;
  screenshotFormat: ScreenshotFormat;
  screenshotAskSaveLocation: boolean;
  screenshotRetina2x: boolean;
  notifyScreenshotSaved: boolean;
  notifyDuplicatesFound: boolean;
  notifyAutoImport: boolean;
  notifyFilesAdded: boolean;
  notifySoundEnabled: boolean;
  autoImportEnabled: boolean;
  autoImportFolderPath: string | null;
  autoImportSourceFilesAction: ImportSourceFilesAction;
  /** Настройки автоимпорта по id библиотеки (п.18C). */
  autoImportByLibraryId: Record<string, AutoImportLibrarySettings>;
  importApiEnabled: boolean;
  importApiPrefixEnabled: boolean;
  importApiPrefixText: string;
  /** Secret for Import API / browser extension (`X-ARC-Local-Token`). */
  localApiSecret: string;
  /** Secret for HTTP MCP (`X-ARC-Local-Token`). Independent from localApiSecret. */
  mcpApiSecret: string;
  mcpServerEnabled: boolean;
  mcpToolsEnabled: McpToolsEnabledMap;
  /** AI semantic search master toggle (same as aiSearchEnabled). */
  aiSemanticSearchEnabled: boolean;
  /** Explicit search toggle (synced with aiSemanticSearchEnabled). */
  aiSearchEnabled: boolean;
  /** Active search embedding model. */
  aiSearchModelId: SearchModelId;
  /** On-demand AI description button in card detail (does not control search ai_caption). */
  aiCaptionEnabled: boolean;
  /** One-shot: aiCaptionEnabled forced off after on-demand UX migration. */
  aiCaptionOnDemandMigrated: boolean;
  /** @deprecated Migrated to aiSearchModelId + aiCaptionEnabled */
  aiModelTier: AiModelTier;
  aiThreads: number;
  aiGpuLayers: number;
  aiMaxRamMb: number;
  aiResourcePreset: number;
  aiSearchStrictness: number;
  aiRerankerEnabled: boolean;
  aiAutoTagQwen: boolean;
  aiAutoTagWd: boolean;
  aiAutoTagEnabled: boolean;
  /** Пользователь явно поставил модель автотегов в этом разделе. */
  aiAutoTagModelInstalled: boolean;
  /** One-shot: флаг модели больше не наследуется от тумблера автотегов. */
  aiAutoTagProductV2: boolean;
  aiAutoTagVolume: number;
  aiAutoTagPrecision: number;
  aiAutoTagCatalogMode: 'reuse' | 'reuse_create';
  aiAutoTagOnImport: boolean;
  /** AI-описание видео после импорта (сумма подписей с до 3 кадров). */
  aiVideoCaptionOnImport: boolean;
  /** JoyCaption: тип описания для индексации / AI-описаний. */
  aiCaptionType: JoyCaptionTypeId;
  /** JoyCaption: длина (0|20|40|60|80|100). */
  aiCaptionLengthLevel: JoyCaptionLengthLevel;
  /** JoyCaption: доп. опции (whitelist ids). */
  aiCaptionExtraIds: JoyCaptionExtraId[];
  galleryCollectionsStripEnabled: boolean;
  galleryCollectionsSortMode: GalleryCollectionsSortMode;
  uiTheme: UiThemePreference;
  videoAutoplay: boolean;
  detailCardTemplate: DetailCardTemplateV1;
};

const FILENAME = 'arc-app-preferences.json';

let cached: AppPreferencesV1 | null = null;
let ipcRegistered = false;

function sanitizeOnboardingSetupStep(raw: unknown): OnboardingSetupStep {
  if (raw === 1 || raw === 2) return raw;
  return 0;
}

function sanitizeOnboardingTourStep(raw: unknown, maxStep = 16): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const n = Math.round(raw);
  return Math.max(0, Math.min(maxStep, n));
}

function generateLocalApiSecret(): string {
  return randomBytes(24).toString('hex');
}

export function defaultAppPreferences(): AppPreferencesV1 {
  return {
    version: 1,
    onboardingSetupCompleted: false,
    onboardingSetupStep: 0,
    onboardingTourCompleted: false,
    onboardingTourStep: 0,
    onboardingRestTourPending: false,
    onboardingRestTourOfferDismissed: false,
    onboardingRestTourStarted: false,
    launchAtLogin: false,
    launchAtLoginHidden: false,
    closeToTrayOnWindowClose: true,
    importSourceFilesAction: 'ask',
    deleteCardsUseTrash: true,
    confirmCardDeletion: true,
    trashRetentionDays: 30,
    screenshotsEnabled: true,
    screenshotFormat: 'webp',
    screenshotAskSaveLocation: false,
    screenshotRetina2x: false,
    notifyScreenshotSaved: true,
    notifyDuplicatesFound: true,
    notifyAutoImport: true,
    notifyFilesAdded: true,
    notifySoundEnabled: true,
    autoImportEnabled: false,
    autoImportFolderPath: null,
    autoImportSourceFilesAction: 'ask',
    autoImportByLibraryId: {},
    importApiEnabled: true,
    importApiPrefixEnabled: false,
    importApiPrefixText: '',
    localApiSecret: generateLocalApiSecret(),
    mcpApiSecret: generateLocalApiSecret(),
    mcpServerEnabled: false,
    mcpToolsEnabled: defaultMcpToolsEnabled(),
    aiSemanticSearchEnabled: false,
    aiSearchEnabled: false,
    aiSearchModelId: 'siglip2-base-patch16-224',
    aiCaptionEnabled: false,
    aiCaptionOnDemandMigrated: true,
    aiModelTier: 'light',
    aiThreads: 4,
    aiGpuLayers: 0,
    aiMaxRamMb: 4096,
    aiResourcePreset: 50,
    aiSearchStrictness: 50,
    aiRerankerEnabled: false,
    aiAutoTagQwen: false,
    aiAutoTagWd: false,
    aiAutoTagEnabled: false,
    aiAutoTagModelInstalled: false,
    aiAutoTagProductV2: true,
    aiAutoTagVolume: 50,
    aiAutoTagPrecision: 50,
    aiAutoTagCatalogMode: 'reuse',
    aiAutoTagOnImport: false,
    aiVideoCaptionOnImport: false,
    aiCaptionType: 'descriptive_casual',
    aiCaptionLengthLevel: 80,
    aiCaptionExtraIds: [],
    galleryCollectionsStripEnabled: true,
    galleryCollectionsSortMode: 'chrono',
    uiTheme: 'dark',
    videoAutoplay: true,
    detailCardTemplate: defaultDetailCardTemplate()
  };
}

function sanitizeGalleryCollectionsSortMode(raw: unknown): GalleryCollectionsSortMode {
  if (raw === 'count' || raw === 'random') return raw;
  return 'chrono';
}

function prefsPath(): string {
  return path.join(app.getPath('userData'), FILENAME);
}

function sanitizeImportAction(raw: unknown): ImportSourceFilesAction {
  if (raw === 'trash') return 'trash';
  return 'ask';
}

function sanitizeAutoImportByLibraryId(raw: unknown): Record<string, AutoImportLibrarySettings> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, AutoImportLibrarySettings> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id.trim() || !value || typeof value !== 'object') continue;
    const row = value as Record<string, unknown>;
    out[id] = {
      enabled: typeof row.enabled === 'boolean' ? row.enabled : false,
      folderPath:
        typeof row.folderPath === 'string' && row.folderPath.trim()
          ? path.resolve(row.folderPath.trim())
          : null,
      sourceFilesAction: sanitizeImportAction(row.sourceFilesAction)
    };
  }
  return out;
}

/** Настройки автоимпорта для активной библиотеки (без fallback на чужую папку). */
export function resolveAutoImportForLibraryId(
  prefs: AppPreferencesV1,
  libraryId: string | null | undefined
): AutoImportLibrarySettings {
  if (libraryId && prefs.autoImportByLibraryId[libraryId]) {
    return prefs.autoImportByLibraryId[libraryId]!;
  }
  // Legacy single-library: глобальные поля, пока нет per-library записи
  if (!libraryId) {
    return {
      enabled: prefs.autoImportEnabled,
      folderPath: prefs.autoImportFolderPath,
      sourceFilesAction: prefs.autoImportSourceFilesAction
    };
  }
  return {
    enabled: false,
    folderPath: null,
    sourceFilesAction: prefs.autoImportSourceFilesAction
  };
}

/** Одноразово перенести legacy global auto-import в запись активной библиотеки. */
export async function seedAutoImportFromLegacyIfNeeded(libraryId: string | null | undefined): Promise<void> {
  if (!libraryId) return;
  const prefs = readAppPreferencesSync();
  if (prefs.autoImportByLibraryId[libraryId]) return;
  if (!prefs.autoImportEnabled && !prefs.autoImportFolderPath) return;
  await writeAppPreferences({
    autoImportByLibraryId: {
      ...prefs.autoImportByLibraryId,
      [libraryId]: {
        enabled: prefs.autoImportEnabled,
        folderPath: prefs.autoImportFolderPath,
        sourceFilesAction: prefs.autoImportSourceFilesAction
      }
    }
  });
}

export async function removeAutoImportForLibraryId(libraryId: string): Promise<void> {
  const prefs = readAppPreferencesSync();
  if (!prefs.autoImportByLibraryId[libraryId]) return;
  const next = { ...prefs.autoImportByLibraryId };
  delete next[libraryId];
  await writeAppPreferences({ autoImportByLibraryId: next });
}

function sanitizeScreenshotFormat(raw: unknown): ScreenshotFormat {
  if (raw === 'png' || raw === 'jpg' || raw === 'webp') return raw;
  return 'webp';
}

function sanitizeAiModelTier(raw: unknown): AiModelTier {
  if (raw === 'medium' || raw === 'heavy') return 'heavy';
  return 'light';
}

function sanitizeSearchModelId(raw: unknown): SearchModelId {
  if (isSearchModelId(raw)) return raw;
  return 'siglip2-base-patch16-224';
}

/** Migrate legacy aiModelTier + aiSemanticSearchEnabled into split prefs. */
function migrateAiPrefsFromLegacy(
  raw: Partial<AppPreferencesV1> & Record<string, unknown>,
  d: AppPreferencesV1
): Pick<
  AppPreferencesV1,
  'aiSemanticSearchEnabled' | 'aiSearchEnabled' | 'aiSearchModelId' | 'aiCaptionEnabled' | 'aiModelTier'
> {
  const legacyTier = sanitizeAiModelTier(raw.aiModelTier ?? d.aiModelTier);
  const hasNewSearchFlag = typeof raw.aiSearchEnabled === 'boolean';
  const hasNewCaptionFlag = typeof raw.aiCaptionEnabled === 'boolean';
  const hasNewModelId = isSearchModelId(raw.aiSearchModelId);
  const semantic =
    typeof raw.aiSemanticSearchEnabled === 'boolean'
      ? raw.aiSemanticSearchEnabled
      : typeof raw.aiSearchEnabled === 'boolean'
        ? raw.aiSearchEnabled
        : d.aiSemanticSearchEnabled;

  const aiSearchEnabled = hasNewSearchFlag ? (raw.aiSearchEnabled as boolean) : semantic;
  // Legacy heavy tier used to imply caption; after on-demand migration that link is broken in sanitizeFromDisk.
  const aiCaptionEnabled = hasNewCaptionFlag
    ? (raw.aiCaptionEnabled as boolean)
    : legacyTier === 'heavy';
  const aiSearchModelId = hasNewModelId
    ? (raw.aiSearchModelId as SearchModelId)
    : 'siglip2-base-patch16-224';

  // Keep aiModelTier derived for any leftover readers
  const aiModelTier: AiModelTier = aiCaptionEnabled ? 'heavy' : 'light';

  return {
    aiSemanticSearchEnabled: aiSearchEnabled,
    aiSearchEnabled,
    aiSearchModelId,
    aiCaptionEnabled,
    aiModelTier
  };
}

function sanitizeUiTheme(raw: unknown): UiThemePreference {
  if (raw === 'light' || raw === 'system') return raw;
  return 'dark';
}

function sanitizeImportApiPrefixText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 64);
}

function sanitizeFromDisk(raw: Partial<AppPreferencesV1> & Record<string, unknown>): AppPreferencesV1 {
  const d = defaultAppPreferences();

  const sanitized: AppPreferencesV1 = {
    version: 1,
    launchAtLogin: typeof raw.launchAtLogin === 'boolean' ? raw.launchAtLogin : d.launchAtLogin,
    launchAtLoginHidden:
      typeof raw.launchAtLoginHidden === 'boolean' ? raw.launchAtLoginHidden : d.launchAtLoginHidden,
    closeToTrayOnWindowClose:
      typeof raw.closeToTrayOnWindowClose === 'boolean' ? raw.closeToTrayOnWindowClose : d.closeToTrayOnWindowClose,
    importSourceFilesAction: sanitizeImportAction(raw.importSourceFilesAction),
    deleteCardsUseTrash: typeof raw.deleteCardsUseTrash === 'boolean' ? raw.deleteCardsUseTrash : d.deleteCardsUseTrash,
    confirmCardDeletion: typeof raw.confirmCardDeletion === 'boolean' ? raw.confirmCardDeletion : d.confirmCardDeletion,
    trashRetentionDays: sanitizeTrashRetentionDays(raw.trashRetentionDays ?? d.trashRetentionDays),
    screenshotsEnabled: typeof raw.screenshotsEnabled === 'boolean' ? raw.screenshotsEnabled : d.screenshotsEnabled,
    screenshotFormat: sanitizeScreenshotFormat(raw.screenshotFormat),
    screenshotAskSaveLocation:
      typeof raw.screenshotAskSaveLocation === 'boolean' ? raw.screenshotAskSaveLocation : d.screenshotAskSaveLocation,
    screenshotRetina2x: typeof raw.screenshotRetina2x === 'boolean' ? raw.screenshotRetina2x : d.screenshotRetina2x,
    notifyScreenshotSaved:
      typeof raw.notifyScreenshotSaved === 'boolean' ? raw.notifyScreenshotSaved : d.notifyScreenshotSaved,
    notifyDuplicatesFound:
      typeof raw.notifyDuplicatesFound === 'boolean' ? raw.notifyDuplicatesFound : d.notifyDuplicatesFound,
    notifyAutoImport: typeof raw.notifyAutoImport === 'boolean' ? raw.notifyAutoImport : d.notifyAutoImport,
    notifyFilesAdded: typeof raw.notifyFilesAdded === 'boolean' ? raw.notifyFilesAdded : d.notifyFilesAdded,
    notifySoundEnabled: typeof raw.notifySoundEnabled === 'boolean' ? raw.notifySoundEnabled : d.notifySoundEnabled,
    autoImportEnabled: typeof raw.autoImportEnabled === 'boolean' ? raw.autoImportEnabled : d.autoImportEnabled,
    autoImportFolderPath:
      typeof raw.autoImportFolderPath === 'string' && raw.autoImportFolderPath.trim()
        ? path.resolve(raw.autoImportFolderPath.trim())
        : d.autoImportFolderPath,
    autoImportSourceFilesAction: sanitizeImportAction(raw.autoImportSourceFilesAction ?? d.autoImportSourceFilesAction),
    autoImportByLibraryId: sanitizeAutoImportByLibraryId(raw.autoImportByLibraryId),
    importApiEnabled: typeof raw.importApiEnabled === 'boolean' ? raw.importApiEnabled : d.importApiEnabled,
    importApiPrefixEnabled:
      typeof raw.importApiPrefixEnabled === 'boolean' ? raw.importApiPrefixEnabled : d.importApiPrefixEnabled,
    importApiPrefixText: sanitizeImportApiPrefixText(raw.importApiPrefixText ?? d.importApiPrefixText),
    localApiSecret:
      typeof raw.localApiSecret === 'string' && raw.localApiSecret.trim().length >= 16
        ? raw.localApiSecret.trim()
        : generateLocalApiSecret(),
    // Migration B: missing/short mcpApiSecret → generate new (do not copy localApiSecret).
    mcpApiSecret:
      typeof raw.mcpApiSecret === 'string' && raw.mcpApiSecret.trim().length >= 16
        ? raw.mcpApiSecret.trim()
        : generateLocalApiSecret(),
    mcpServerEnabled: typeof raw.mcpServerEnabled === 'boolean' ? raw.mcpServerEnabled : d.mcpServerEnabled,
    mcpToolsEnabled: sanitizeMcpToolsEnabled(raw.mcpToolsEnabled ?? d.mcpToolsEnabled),
    ...migrateAiPrefsFromLegacy(raw, d),
    aiCaptionOnDemandMigrated:
      typeof raw.aiCaptionOnDemandMigrated === 'boolean' ? raw.aiCaptionOnDemandMigrated : false,
    aiThreads: typeof raw.aiThreads === 'number' ? Math.max(1, Math.min(32, Math.round(raw.aiThreads))) : d.aiThreads,
    aiGpuLayers:
      typeof raw.aiGpuLayers === 'number' ? Math.max(0, Math.min(128, Math.round(raw.aiGpuLayers))) : d.aiGpuLayers,
    aiMaxRamMb:
      typeof raw.aiMaxRamMb === 'number' ? Math.max(512, Math.min(65536, Math.round(raw.aiMaxRamMb))) : d.aiMaxRamMb,
    aiResourcePreset:
      typeof raw.aiResourcePreset === 'number'
        ? Math.max(10, Math.min(100, Math.round(raw.aiResourcePreset)))
        : d.aiResourcePreset,
    aiSearchStrictness:
      typeof raw.aiSearchStrictness === 'number'
        ? Math.max(0, Math.min(100, Math.round(raw.aiSearchStrictness / 5) * 5))
        : d.aiSearchStrictness,
    aiRerankerEnabled: typeof raw.aiRerankerEnabled === 'boolean' ? raw.aiRerankerEnabled : d.aiRerankerEnabled,
    aiAutoTagEnabled: typeof raw.aiAutoTagEnabled === 'boolean' ? raw.aiAutoTagEnabled : d.aiAutoTagEnabled,
    aiAutoTagModelInstalled:
      typeof raw.aiAutoTagModelInstalled === 'boolean'
        ? raw.aiAutoTagModelInstalled
        : d.aiAutoTagModelInstalled,
    aiAutoTagProductV2: raw.aiAutoTagProductV2 === true,
    aiAutoTagVolume:
      typeof raw.aiAutoTagVolume === 'number'
        ? Math.max(0, Math.min(100, Math.round(raw.aiAutoTagVolume / 5) * 5))
        : d.aiAutoTagVolume,
    aiAutoTagQwen: raw.aiAutoTagQwen === true,
    aiAutoTagWd: raw.aiAutoTagWd === true,
    aiAutoTagPrecision:
      typeof raw.aiAutoTagPrecision === 'number'
        ? Math.max(0, Math.min(100, Math.round(raw.aiAutoTagPrecision / 5) * 5))
        : d.aiAutoTagPrecision,
    aiAutoTagCatalogMode: raw.aiAutoTagCatalogMode === 'reuse_create' ? 'reuse_create' : 'reuse',
    aiAutoTagOnImport: typeof raw.aiAutoTagOnImport === 'boolean' ? raw.aiAutoTagOnImport : d.aiAutoTagOnImport,
    aiVideoCaptionOnImport:
      typeof raw.aiVideoCaptionOnImport === 'boolean' ? raw.aiVideoCaptionOnImport : d.aiVideoCaptionOnImport,
    aiCaptionType: sanitizeJoyCaptionType(raw.aiCaptionType ?? d.aiCaptionType),
    aiCaptionLengthLevel: sanitizeJoyCaptionLengthLevel(raw.aiCaptionLengthLevel ?? d.aiCaptionLengthLevel),
    aiCaptionExtraIds: sanitizeJoyCaptionExtraIds(raw.aiCaptionExtraIds ?? d.aiCaptionExtraIds),
    galleryCollectionsStripEnabled:
      typeof raw.galleryCollectionsStripEnabled === 'boolean'
        ? raw.galleryCollectionsStripEnabled
        : d.galleryCollectionsStripEnabled,
    galleryCollectionsSortMode: sanitizeGalleryCollectionsSortMode(
      raw.galleryCollectionsSortMode ?? d.galleryCollectionsSortMode
    ),
    uiTheme: sanitizeUiTheme(raw.uiTheme ?? d.uiTheme),
    onboardingSetupCompleted:
      typeof raw.onboardingSetupCompleted === 'boolean'
        ? raw.onboardingSetupCompleted
        : d.onboardingSetupCompleted,
    onboardingSetupStep: sanitizeOnboardingSetupStep(raw.onboardingSetupStep ?? d.onboardingSetupStep),
    onboardingTourCompleted:
      typeof raw.onboardingTourCompleted === 'boolean'
        ? raw.onboardingTourCompleted
        : d.onboardingTourCompleted,
    onboardingTourStep: sanitizeOnboardingTourStep(raw.onboardingTourStep ?? d.onboardingTourStep),
    onboardingRestTourPending:
      typeof raw.onboardingRestTourPending === 'boolean'
        ? raw.onboardingRestTourPending
        : d.onboardingRestTourPending,
    onboardingRestTourOfferDismissed:
      typeof raw.onboardingRestTourOfferDismissed === 'boolean'
        ? raw.onboardingRestTourOfferDismissed
        : d.onboardingRestTourOfferDismissed,
    onboardingRestTourStarted:
      typeof raw.onboardingRestTourStarted === 'boolean'
        ? raw.onboardingRestTourStarted
        : d.onboardingRestTourStarted,
    videoAutoplay: typeof raw.videoAutoplay === 'boolean' ? raw.videoAutoplay : d.videoAutoplay,
    detailCardTemplate: sanitizeDetailCardTemplate(raw.detailCardTemplate ?? d.detailCardTemplate)
  };

  if (!sanitized.launchAtLogin) {
    sanitized.launchAtLoginHidden = false;
  }

  // One-shot: user-facing AI description is on-demand only; force toggle off for existing installs.
  if (!sanitized.aiCaptionOnDemandMigrated) {
    sanitized.aiCaptionEnabled = false;
    sanitized.aiCaptionOnDemandMigrated = true;
    sanitized.aiModelTier = 'light';
  }

  // One-shot: «включить автотеги» больше не означает «модель установлена».
  if (!sanitized.aiAutoTagProductV2) {
    sanitized.aiAutoTagModelInstalled = false;
    sanitized.aiAutoTagProductV2 = true;
  }

  return sanitized;
}

/** Exported for unit tests (mcpApiSecret migration B). */
export function sanitizeAppPreferencesFromDisk(
  raw: Partial<AppPreferencesV1> & Record<string, unknown>
): AppPreferencesV1 {
  return sanitizeFromDisk(raw);
}

function applyPatch(current: AppPreferencesV1, patch: Partial<AppPreferencesV1>): AppPreferencesV1 {
  const next: AppPreferencesV1 = { ...current, version: 1 };

  if ('launchAtLogin' in patch && typeof patch.launchAtLogin === 'boolean') {
    next.launchAtLogin = patch.launchAtLogin;
  }
  if ('launchAtLoginHidden' in patch && typeof patch.launchAtLoginHidden === 'boolean') {
    next.launchAtLoginHidden = patch.launchAtLoginHidden;
  }
  if (!next.launchAtLogin) {
    next.launchAtLoginHidden = false;
  }
  if ('closeToTrayOnWindowClose' in patch && typeof patch.closeToTrayOnWindowClose === 'boolean') {
    next.closeToTrayOnWindowClose = patch.closeToTrayOnWindowClose;
  }
  if ('importSourceFilesAction' in patch) {
    next.importSourceFilesAction = sanitizeImportAction(patch.importSourceFilesAction);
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
      next.autoImportFolderPath = path.resolve(patch.autoImportFolderPath.trim());
    } else {
      next.autoImportFolderPath = null;
    }
  }
  if ('autoImportSourceFilesAction' in patch) {
    next.autoImportSourceFilesAction = sanitizeImportAction(patch.autoImportSourceFilesAction);
  }
  if ('autoImportByLibraryId' in patch && patch.autoImportByLibraryId && typeof patch.autoImportByLibraryId === 'object') {
    // Полная замена карты (вызовы уже мержат на своей стороне / передают целевой снимок)
    next.autoImportByLibraryId = sanitizeAutoImportByLibraryId(patch.autoImportByLibraryId);
  }
  if ('importApiEnabled' in patch && typeof patch.importApiEnabled === 'boolean') {
    next.importApiEnabled = patch.importApiEnabled;
  }
  if ('importApiPrefixEnabled' in patch && typeof patch.importApiPrefixEnabled === 'boolean') {
    next.importApiPrefixEnabled = patch.importApiPrefixEnabled;
  }
  if ('importApiPrefixText' in patch) {
    next.importApiPrefixText = sanitizeImportApiPrefixText(patch.importApiPrefixText);
  }
  if ('localApiSecret' in patch && typeof patch.localApiSecret === 'string') {
    const trimmed = patch.localApiSecret.trim();
    if (trimmed === '') {
      next.localApiSecret = generateLocalApiSecret();
    } else if (trimmed.length >= 16) {
      next.localApiSecret = trimmed;
    }
  }
  if ('mcpApiSecret' in patch && typeof patch.mcpApiSecret === 'string') {
    const trimmed = patch.mcpApiSecret.trim();
    if (trimmed === '') {
      next.mcpApiSecret = generateLocalApiSecret();
    } else if (trimmed.length >= 16) {
      next.mcpApiSecret = trimmed;
    }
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
    next.aiSearchModelId = sanitizeSearchModelId(patch.aiSearchModelId);
  }
  if ('aiCaptionEnabled' in patch && typeof patch.aiCaptionEnabled === 'boolean') {
    next.aiCaptionEnabled = patch.aiCaptionEnabled;
  }
  if ('aiCaptionOnDemandMigrated' in patch && typeof patch.aiCaptionOnDemandMigrated === 'boolean') {
    next.aiCaptionOnDemandMigrated = patch.aiCaptionOnDemandMigrated;
  }
  if ('aiModelTier' in patch) {
    // Legacy writes: map to caption + keep search model
    next.aiModelTier = sanitizeAiModelTier(patch.aiModelTier);
    if (patch.aiModelTier === 'heavy') next.aiCaptionEnabled = true;
    if (patch.aiModelTier === 'light' && !('aiCaptionEnabled' in patch)) {
      /* do not force caption off unless explicitly migrating */
    }
  }
  next.aiModelTier = next.aiCaptionEnabled ? 'heavy' : 'light';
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

type Tokens = Pick<AppPreferencesV1, 'localApiSecret' | 'mcpApiSecret'>;
let encryptedTokens: string | undefined;
let readOnly = false;
let locked = false;
let warning: string | null = null;

export function getPreferenceWarning(): string | null {
  return warning;
}

function publicPreferences({ localApiSecret, mcpApiSecret, ...settings }: AppPreferencesV1) {
  return settings;
}

async function storageReady(): Promise<boolean> {
  if (!await safeStorage.isAsyncEncryptionAvailable()) return false;
  return process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
}

async function seal({ localApiSecret, mcpApiSecret }: Tokens): Promise<string> {
  if (!await storageReady()) throw new Error('Secure storage unavailable');
  return (await safeStorage.encryptStringAsync(JSON.stringify({ localApiSecret, mcpApiSecret }))).toString('base64');
}

const MAX_SETTINGS_BYTES = 8 * 1024 * 1024;

function readSettingsFile(file: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_SETTINGS_BYTES) throw Error('Invalid settings file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function serialize(prefs: AppPreferencesV1, protectedTokens?: string) {
  const data = JSON.stringify({ ...publicPreferences(prefs), encryptedTokens: protectedTokens }, null, 2);
  if (Buffer.byteLength(data) > MAX_SETTINGS_BYTES) throw Error('Settings file too large');
  return data;
}

function temporaryPath() {
  return prefsPath() + '.' + randomBytes(8).toString('hex') + '.tmp';
}

function backupPath() {
  return prefsPath() + '.bak';
}

function replaceSync(target: string, contents: string) {
  const temp = temporaryPath();
  try {
    fs.writeFileSync(temp, contents, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      try { fs.unlinkSync(temp); } catch { /* No temporary file. */ }
    }
    throw error;
  }
}

async function replaceFile(target: string, contents: string) {
  const temp = temporaryPath();
  try {
    await writeFile(temp, contents, { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(temp).catch(() => undefined);
    throw error;
  }
}

function persistMigration(prefs: AppPreferencesV1) {
  try {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
    const data = serialize(prefs, encryptedTokens);
    replaceSync(prefsPath(), data);
    replaceSync(backupPath(), data);
  } catch {
    console.warn('[ARC] Could not persist preferences or their backup');
    warning = 'Не удалось сохранить настройки или их резервную копию. Проверьте свободное место и доступ к папке профиля.';
  }
}

// API hosts start only after initialization. Early synchronous callbacks cannot access tokens.
let initializing: Promise<AppPreferencesV1> | undefined;
export function readAppPreferencesSync(): AppPreferencesV1 {
  return cached ?? { ...defaultAppPreferences(), localApiSecret: '', mcpApiSecret: '', importApiEnabled: false, mcpServerEnabled: false };
}

export async function readAppPreferences(): Promise<AppPreferencesV1> {
  if (cached) return cached;
  initializing ??= initializePreferences().finally(() => { initializing = undefined; });
  return initializing;
}

async function initializePreferences(): Promise<AppPreferencesV1> {
  let recovering = false;
  let refreshTokens = false;
  let raw: Partial<AppPreferencesV1> & Record<string, unknown> = {};
  try {
    raw = readSettingsFile(prefsPath());
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SyntaxError('Invalid settings');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Only a parse error permits recovery. Never overwrite an inaccessible file.
      try {
        if (!(error instanceof SyntaxError)) throw error;
        const backup = readSettingsFile(backupPath());
        if (typeof backup?.encryptedTokens !== 'string' || !backup.encryptedTokens || backup.version !== 1) {
          throw new Error('Invalid preference backup');
        }
        recovering = true;
        raw = backup;
      } catch {
        readOnly = true;
        warning = 'Не удалось прочитать настройки. ARC сохранил исходный файл и временно отключил запись настроек.';
        console.warn('[ARC] Cannot read preferences. Original file preserved.');
        cached = readAppPreferencesSync();
        return cached;
      }
    }
  }

  const mixedFormat = 'encryptedTokens' in raw && ('localApiSecret' in raw || 'mcpApiSecret' in raw);
  if ('encryptedTokens' in raw) {
    try {
      if (typeof raw.encryptedTokens !== 'string') {
        readOnly = true;
        throw new Error('Unknown token format');
      }
      encryptedTokens = raw.encryptedTokens;
      if (!await storageReady()) throw new Error('Secure storage unavailable');
      const decoded = await safeStorage.decryptStringAsync(Buffer.from(encryptedTokens, 'base64'));
      const tokens: Tokens = JSON.parse(decoded.result);
      refreshTokens = decoded.shouldReEncrypt;
      for (const key of ['localApiSecret', 'mcpApiSecret'] as const) {
        if (typeof tokens[key] !== 'string' || tokens[key].trim().length < 16) throw new Error('Invalid token');
        raw[key] = tokens[key];
      }
    } catch {
      locked = true;
      if (recovering || !encryptedTokens) readOnly = true;
      warning = 'ARC не смог расшифровать секреты расширения и MCP. Разблокируйте системное хранилище и перезапустите ARC.';
      console.warn('[ARC] Cannot unlock API credentials. Restart after unlocking system storage.');
      cached = { ...sanitizeFromDisk(raw), localApiSecret: '', mcpApiSecret: '' };
      return cached;
    }
  }
  const parsed = sanitizeFromDisk(raw);
  if (!encryptedTokens) {
    try {
      encryptedTokens = await seal(parsed);
    } catch {
      // Preserve existing legacy credentials until the OS vault can accept them.
      readOnly = Boolean(raw.localApiSecret || raw.mcpApiSecret);
      warning = readOnly
        ? 'Системное хранилище недоступно. ARC сохранил старые настройки без изменений. Разблокируйте хранилище и перезапустите ARC для переноса секретов.'
        : 'Системное хранилище недоступно. Секреты расширения и MCP действуют только до перезапуска ARC.';
      console.warn('[ARC] Secure storage unavailable. API credentials were not saved.');
      cached = parsed;
      return cached;
    }
  } else if (refreshTokens) {
    try {
      encryptedTokens = await seal(parsed);
    } catch {
      // Preserve the working ciphertext until the next successful key rotation.
      warning = 'Не удалось обновить ключ шифрования. ARC повторит попытку при следующем запуске.';
    }
  }
  cached = parsed;
  if (recovering) {
    try {
      fs.copyFileSync(prefsPath(), prefsPath() + '.corrupt-' + Date.now(), fs.constants.COPYFILE_EXCL);
      warning = 'ARC восстановил настройки из резервной копии. Повреждённый файл сохранён в папке профиля.';
    } catch {
      readOnly = true;
      warning = 'Не удалось сохранить копию повреждённого файла. Запись настроек отключена.';
      return cached;
    }
  }
  if (recovering || mixedFormat || refreshTokens || !raw.encryptedTokens || !raw.aiCaptionOnDemandMigrated || raw.aiAutoTagProductV2 !== true) {
    persistMigration(cached);
  } else {
    // A previous migration or rotation may have committed the primary file only.
    let backupCurrent = false;
    try {
      const backup = readSettingsFile(backupPath());
      backupCurrent = backup?.version === 1 && backup.encryptedTokens === encryptedTokens &&
        !('localApiSecret' in backup) && !('mcpApiSecret' in backup);
    } catch { /* Missing or incomplete backup. */ }
    if (!backupCurrent) {
      try {
        replaceSync(backupPath(), serialize(cached, encryptedTokens));
      } catch {
        warning = 'ARC не смог обновить резервную копию настроек.';
      }
    }
  }
  return cached;
}

export function getCloseToTrayOnWindowClose(): boolean {
  return readAppPreferencesSync().closeToTrayOnWindowClose;
}

export function shouldStartHiddenInTray(prefs: AppPreferencesV1, needsOnboarding: boolean): boolean {
  return shouldStartHiddenInTrayFromLaunch(
    prefs.launchAtLogin,
    prefs.launchAtLoginHidden,
    needsOnboarding,
    process.argv,
    app.getLoginItemSettings()
  );
}

let preferenceWrites = Promise.resolve();

export async function writeAppPreferences(patch: Partial<AppPreferencesV1>): Promise<AppPreferencesV1> {
  const pending = preferenceWrites.then(async () => {
    const current = await readAppPreferences();
    if (readOnly) throw new Error('Preferences unavailable. Original file preserved.');
    const next = applyPatch(current, patch);
    let sealed = encryptedTokens;
    if (next.localApiSecret !== current.localApiSecret || next.mcpApiSecret !== current.mcpApiSecret) {
      if (locked) throw new Error('Secure storage locked');
      sealed = await seal(next);
    } else if (!sealed && !locked && await storageReady()) {
      sealed = await seal(next);
    }
    const data = serialize(next, sealed);
    await mkdir(path.dirname(prefsPath()), { recursive: true });
    await replaceFile(prefsPath(), data);
    encryptedTokens = sealed;
    cached = next;
    if (sealed && !locked) {
      try {
        await replaceFile(backupPath(), data);
      } catch {
        console.warn('[ARC] Could not refresh preference backup');
      }
    }
    return next;
  });
  preferenceWrites = pending.then(() => undefined, () => undefined);
  const next = await pending;
  if (
    ('launchAtLogin' in patch && typeof patch.launchAtLogin === 'boolean') ||
    ('launchAtLoginHidden' in patch && typeof patch.launchAtLoginHidden === 'boolean')
  ) {
    applyLaunchAtLogin(next.launchAtLogin, next.launchAtLoginHidden);
  }
  if (
    'screenshotsEnabled' in patch ||
    'screenshotFormat' in patch ||
    'screenshotAskSaveLocation' in patch ||
    'screenshotRetina2x' in patch
  ) {
    registerScreenshotShortcut();
    void import('./tray').then((m) => m.refreshAppMenuSurfaces());
  }
  if (
    'autoImportEnabled' in patch ||
    'autoImportFolderPath' in patch ||
    'autoImportSourceFilesAction' in patch ||
    'autoImportByLibraryId' in patch
  ) {
    const { restartAutoImportWatcher } = await import('./autoImportWatcher');
    restartAutoImportWatcher();
  }
  if (
    'importApiEnabled' in patch ||
    'importApiPrefixEnabled' in patch ||
    'importApiPrefixText' in patch ||
    'localApiSecret' in patch
  ) {
    const { restartImportApiServer } = await import('./importApi/importApiHost');
    await restartImportApiServer();
  }
  if (
    ('mcpServerEnabled' in patch && typeof patch.mcpServerEnabled === 'boolean') ||
    ('mcpToolsEnabled' in patch && patch.mcpToolsEnabled && typeof patch.mcpToolsEnabled === 'object') ||
    'mcpApiSecret' in patch
  ) {
    const { restartMcpServer } = await import('./mcp/mcpHost');
    await restartMcpServer();
  }
  return next;
}

export async function applyStoredLaunchAtLogin(): Promise<void> {
  const prefs = await readAppPreferences();
  applyLaunchAtLogin(prefs.launchAtLogin, prefs.launchAtLoginHidden);
}

export function registerAppPreferencesIpc(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  arcIpc.handle('arc:app-preferences-get', async () => publicPreferences(await readAppPreferences()));

  arcIpc.handle('arc:app-preferences-set', async (_e, patch: unknown) => {
    if (!patch || typeof patch !== 'object') {
      return publicPreferences(await readAppPreferences());
    }
    const { localApiSecret, mcpApiSecret, ...settings } = patch as Partial<AppPreferencesV1>;
    return publicPreferences(await writeAppPreferences(settings));
  });
}
