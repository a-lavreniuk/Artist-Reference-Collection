import { MODEL_PINS } from './modelPins';
/** Shared AI semantic search types (main process + worker). */

/** Catalog roles: three search models + caption (JoyCaption for descriptions / auto-tags). */
export type ModelRole = 'search-siglip2' | 'search-embed-2b' | 'search-embed-8b' | 'caption';

export type SearchModelId =
  | 'siglip2-base-patch16-224'
  | 'qwen3-vl-embedding-2b'
  | 'qwen3-vl-embedding-8b';

export type CaptionModelId = 'qwen3-vl-4b-instruct';

export type AiModelId = SearchModelId | CaptionModelId;

/**
 * @deprecated Prefer ModelRole / SearchModelId. Kept for migration and a few legacy call sites.
 * light ≈ SigLIP 2 search; heavy ≈ caption (JoyCaption) historically bundled search+caption.
 */
export type ModelTier = 'light' | 'heavy';

export type ModelStack = 'transformers' | 'llama-embed' | 'llama-caption';

export type ModelFileSpec = {
  name: string;
  role: 'weights' | 'mmproj';
  /** Separate HF repo when mmproj lives outside main hfId */
  hfId?: string;
};

export function usesLlamaStack(stack: ModelStack): boolean {
  return stack === 'llama-embed' || stack === 'llama-caption';
}

export type ModelCatalogEntry = {
  id: AiModelId;
  role: ModelRole;
  /** @deprecated use role */
  tier?: ModelTier;
  stack: ModelStack;
  hfId: string;
  hfRevision?: string;
  catalogRevision: number;
  label: string;
  description: string;
  sizeLabel: string;
  sizeMb: number;
  minRamMb: number;
  /** Search UI group: light / medium / heavy */
  searchLevel?: 'light' | 'medium' | 'heavy';
  /** @deprecated use files */
  ggufFile?: string;
  /** @deprecated use files */
  mmprojFile?: string;
  files?: ModelFileSpec[];
};

export const SEARCH_MODEL_IDS: SearchModelId[] = [
  'siglip2-base-patch16-224',
  'qwen3-vl-embedding-2b',
  'qwen3-vl-embedding-8b'
];

export const MODEL_ROLES: ModelRole[] = [
  'search-siglip2',
  'search-embed-2b',
  'search-embed-8b',
  'caption'
];

export const SIGLIP_FILES = {
  'config.json': 435,
  'preprocessor_config.json': 394,
  'tokenizer_config.json': 47240,
  'tokenizer.json': 34363039,
  'onnx/text_model_quantized.onnx': 283438275,
  'onnx/vision_model_quantized.onnx': 94553333
} as const;

export const MODEL_CATALOG: Record<ModelRole, ModelCatalogEntry> = {
  'search-siglip2': {
    id: 'siglip2-base-patch16-224',
    role: 'search-siglip2',
    tier: 'light',
    stack: 'transformers',
    hfId: 'onnx-community/siglip2-base-patch16-224-ONNX',
    hfRevision: MODEL_PINS['search-siglip2'].revision,
    catalogRevision: 1,
    label: 'Лёгкая',
    description:
      'SigLIP 2 ищет изображения по запросам на разных языках. Работает на процессоре.',
    sizeLabel: 'до ~3.3 ГБ',
    sizeMb: 413,
    minRamMb: 2048,
    searchLevel: 'light'
  },
  'search-embed-2b': {
    id: 'qwen3-vl-embedding-2b',
    role: 'search-embed-2b',
    stack: 'llama-embed',
    hfId: 'DevQuasar/Qwen.Qwen3-VL-Embedding-2B-GGUF',
    hfRevision: MODEL_PINS['search-embed-2b'].revision,
    catalogRevision: 1,
    label: 'Средняя',
    description:
      'Ищет по смыслу текста и картинки, а не только по внешнему сходству. Лучше понимает запрос и находит близкие референсы.',
    sizeLabel: 'до ~8.5 ГБ',
    sizeMb: 2300,
    minRamMb: 8192,
    searchLevel: 'medium',
    files: [
      { name: 'Qwen.Qwen3-VL-Embedding-2B.Q6_K.gguf', role: 'weights' },
      { name: 'mmproj-Qwen.Qwen3-VL-Embedding-2B.f16.gguf', role: 'mmproj' }
    ]
  },
  'search-embed-8b': {
    id: 'qwen3-vl-embedding-8b',
    role: 'search-embed-8b',
    stack: 'llama-embed',
    hfId: 'mradermacher/Qwen3-VL-Embedding-8B-GGUF',
    hfRevision: MODEL_PINS['search-embed-8b'].revision,
    catalogRevision: 1,
    label: 'Тяжёлая',
    description:
      'Максимальное качество поиска по сложным сценам. Лучше различает тонкие отличия между похожими кадрами.',
    sizeLabel: 'до ~12 ГБ',
    sizeMb: 5800,
    minRamMb: 12288,
    searchLevel: 'heavy',
    files: [
      { name: 'Qwen3-VL-Embedding-8B.Q4_K_M.gguf', role: 'weights' },
      { name: 'Qwen3-VL-Embedding-8B.mmproj-f16.gguf', role: 'mmproj' }
    ]
  },
  caption: {
    id: 'qwen3-vl-4b-instruct',
    role: 'caption',
    tier: 'heavy',
    stack: 'llama-caption',
    hfId: 'unsloth/Qwen3-VL-4B-Instruct-GGUF',
    hfRevision: MODEL_PINS.caption.revision,
    catalogRevision: 2,
    label: 'Qwen3-VL-4B-Instruct',
    description:
      'Анализирует изображение или кадры видео и предлагает метки из каталога. При необходимости создаёт новые метки.',
    sizeLabel: 'до ~5.6 ГБ',
    sizeMb: 4600,
    minRamMb: 8192,
    files: [
      { name: 'Qwen3-VL-4B-Instruct-Q4_K_M.gguf', role: 'weights' },
      { name: 'mmproj-F16.gguf', role: 'mmproj' }
    ]
  }
};

export const SEARCH_ROLE_BY_ID: Record<SearchModelId, ModelRole> = {
  'siglip2-base-patch16-224': 'search-siglip2',
  'qwen3-vl-embedding-2b': 'search-embed-2b',
  'qwen3-vl-embedding-8b': 'search-embed-8b'
};

export function isSearchModelId(raw: unknown): raw is SearchModelId {
  return typeof raw === 'string' && (SEARCH_MODEL_IDS as string[]).includes(raw);
}

export function getRoleForModelId(modelId: string): ModelRole | null {
  for (const role of MODEL_ROLES) {
    if (MODEL_CATALOG[role].id === modelId) return role;
  }
  return null;
}

export function getEntryByModelId(modelId: string): ModelCatalogEntry | null {
  const role = getRoleForModelId(modelId);
  return role ? MODEL_CATALOG[role] : null;
}

/** Legacy: map old light/heavy tier to a catalog role (best-effort). */
export function roleFromLegacyTier(tier: ModelTier): ModelRole {
  return tier === 'heavy' ? 'caption' : 'search-siglip2';
}

export type HardwareInfo = {
  platform: NodeJS.Platform;
  cpuCores: number;
  cpuModel: string | null;
  cpuFrequencyGhz: number | null;
  totalMemoryMb: number;
  hasGpu: boolean;
  hasNvidiaGpu: boolean;
  gpuName: string | null;
  estimatedVramMb: number | null;
  /** @deprecated Prefer recommendedSearchModelId */
  recommendedTier: ModelTier;
  recommendedSearchModelId: SearchModelId;
};

export type AiResourceSettings = {
  threads: number;
  gpuLayers: number;
  maxRamMb: number;
};

export type IndexStatus = {
  indexed: number;
  total: number;
  running: boolean;
  paused: boolean;
  currentCardId: string | null;
  currentCardProgress: number | null;
  /** Current pipeline stage for UI copy. */
  stage?: 'embeddings' | 'captions' | 'tags' | 'art' | 'art-vectors' | null;
  artIndexed?: number;
  artTotal?: number;
  artFailed?: number;
  artUnknown?: number;
  artFallback?: number;
  autoTagPending?: number;
  artVectorIndexed?: number;
  artVectorTotal?: number;
};

export type ModelInstallStatus = {
  role: ModelRole;
  modelId: AiModelId;
  /** @deprecated use role */
  tier?: ModelTier;
  installed: boolean;
  downloading: boolean;
  progressPercent: number | null;
  updateAvailable?: boolean;
  installedCatalogRevision?: number;
  catalogRevision?: number;
};

export type AiModelCardInfo = {
  role: ModelRole;
  modelId: AiModelId;
  /** @deprecated use role */
  tier?: ModelTier;
  label: string;
  description: string;
  sizeLabel: string;
  minRamMb: number;
  supported: boolean;
  searchLevel?: 'light' | 'medium' | 'heavy';
};

export type AiStatus = {
  enabled: boolean;
  activeSearchModelId: SearchModelId | null;
  /** @deprecated use activeSearchModelId */
  activeTier: ModelTier | null;
  /** @deprecated use activeSearchModelId */
  activeModelId: string | null;
  hardware: HardwareInfo;
  supportedSearchModelIds: SearchModelId[];
  /** @deprecated */
  supportedTiers: ModelTier[];
  searchModelCards: AiModelCardInfo[];
  captionModelCard: AiModelCardInfo;
  /** @deprecated combined cards — prefer searchModelCards + captionModelCard */
  modelCards: AiModelCardInfo[];
  resources: AiResourceSettings;
  resourcePreset: number;
  searchStrictness: number;
  rerankerEnabled: boolean;
  rerankerInstalled: boolean;
  autoTagEnabled: boolean;
  autoTagVolume: number;
  autoTagQwenAvailable?: boolean;
  autoTagQwen?: boolean;
  autoTagPrecision: number;
  autoTagCatalogMode: 'reuse' | 'reuse_create';
  autoTagOnImport: boolean;
  index: IndexStatus;
  models: ModelInstallStatus[];
  llamaRuntime: {
    cpuInstalled: boolean;
    cudaInstalled: boolean;
    release: string;
  };
  download: {
    role: ModelRole;
    modelId: AiModelId;
    /** @deprecated */
    tier?: ModelTier;
    percent: number | null;
    phase: 'runtime' | 'model' | 'finalize';
  } | null;
  lastError: string | null;
  setupReady: boolean;
};

export type AiSearchResult = {
  cardId: string;
  score: number;
};

export type WorkerRequest =
  | { type: 'embed-tag'; id: number; text: string; modelsDir: string }
  | { type: 'ping' }
  | { type: 'init'; role: ModelRole; modelsDir: string; resources: AiResourceSettings }
  | { type: 'download-model'; role: ModelRole; modelsDir: string; resources: AiResourceSettings }
  | { type: 'test-model'; role: ModelRole; modelsDir: string; resources: AiResourceSettings }
  | { type: 'cancel-download' }
  | { type: 'pause-download' }
  | { type: 'resume-download' }
  | { type: 'embed-image'; imagePath: string; modelId: string }
  | { type: 'embed-text'; text: string; modelId: string }
  | { type: 'unload' };

export type WorkerResponse =
  | { type: 'tag-vector'; id: number; vector: number[] }
  | { type: 'tag-error'; id: number; message: string }
  | { type: 'pong' }
  | { type: 'ready'; modelId: string; role: ModelRole; tier?: ModelTier }
  | {
      type: 'download-progress';
      role: ModelRole;
      tier?: ModelTier;
      percent: number;
      bytesReceived?: number;
      bytesTotal?: number;
    }
  | { type: 'download-complete'; role: ModelRole; tier?: ModelTier; modelId: string }
  | { type: 'download-error'; role: ModelRole; tier?: ModelTier; message: string }
  | {
      type: 'test-result';
      role: ModelRole;
      tier?: ModelTier;
      ok: boolean;
      message: string;
      vectorDim?: number;
    }
  | { type: 'embedding'; requestType: 'embed-image' | 'embed-text'; vector: number[] }
  | { type: 'error'; message: string; recoverable?: boolean };

export const AI_SEARCH_CACHE_TTL_MS = 30_000;
