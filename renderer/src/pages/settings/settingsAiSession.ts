import type { ToastAlertVariant } from '../../components/alert/ToastAlert';
import { dispatchAiSetupChanged } from '../../search/aiSearchEvents';
import type { AiModelRole, AiModelRef, AiIndexStatus, AiStatus } from '../../services/aiTypes';
import { patchAppPreferences } from '../../services/appPreferencesRuntime';
import { showAppNotification } from '../../services/notificationService';

function notifyAiAlert(message: string, variant: ToastAlertVariant): void {
  showAppNotification({ message, variant });
}

export function logAiModelClient(message: string, detail?: Record<string, unknown>): void {
  const suffix = detail && Object.keys(detail).length > 0 ? ` ${JSON.stringify(detail)}` : '';
  console.log(`[ARC AI] модель: ${message}${suffix}`);
}

export type DownloadPhase = 'runtime' | 'model' | 'finalize' | null;
export type AiSetupPhase = 'off' | 'analyzing' | 'models' | 'ready';
export type AiDownloadOperation = 'install' | 'update' | null;

/** Share of the overall bar for llama runtime install (phase `runtime`), only when it actually ran. */
const RUNTIME_PROGRESS_WEIGHT = 40;
/** Share of the overall bar for finalize/register (phase `finalize`). */
const FINALIZE_PROGRESS_WEIGHT = 10;
const INDEX_PROGRESS_THROTTLE_MS = 300;
const INDEX_FALLBACK_POLL_MS = 12_000;

type IndexProgressPayload = {
  done: number;
  total: number;
  running?: boolean;
  currentCardId?: string | null;
  currentCardProgress?: number | null;
  stage?: 'embeddings' | 'captions' | 'tags' | 'art' | 'art-vectors' | null;
};

export type CudaPromptState = {
  tier: string;
  onConfirm: () => void;
  onCancel: () => void;
} | null;

type SessionState = {
  status: AiStatus | null;
  loading: boolean;
  analyzing: boolean;
  downloadTier: string | null;
  downloadPercent: number | null;
  downloadPhase: DownloadPhase;
  downloadBytesReceived: number | null;
  downloadBytesTotal: number | null;
  downloadPaused: boolean;
  /** True only if runtime phase reported progress < 100 (actual download, not instant skip). */
  downloadReserveRuntimeBand: boolean;
  cudaPrompt: CudaPromptState;
  busy: boolean;
  testingTier: string | null;
  downloadOperation: AiDownloadOperation;
  indexEtaHint: string | null;
};

const listeners = new Set<() => void>();
let subscriberCount = 0;
let sessionInitialized = false;
let downloadPollTimer: ReturnType<typeof setInterval> | null = null;
let indexPollTimer: ReturnType<typeof setInterval> | null = null;
let cudaPromptResolver: ((install: boolean) => void) | null = null;
let indexEtaSamples: Array<{ at: number; indexed: number }> = [];
let lastDownloadSpeedSample: { at: number; bytes: number } | null = null;
let smoothedDownloadSpeedMbps: number | null = null;
let pendingIndexProgress: IndexProgressPayload | null = null;
let indexProgressFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lastIndexProgressFlushAt = 0;

let state: SessionState = {
  status: null,
  loading: true,
  analyzing: false,
  downloadTier: null,
  downloadPercent: null,
  downloadPhase: null,
  downloadBytesReceived: null,
  downloadBytesTotal: null,
  downloadPaused: false,
  downloadReserveRuntimeBand: false,
  cudaPrompt: null,
  busy: false,
  testingTier: null,
  downloadOperation: null,
  indexEtaHint: null
};

function isVisionRole(role: string): boolean {
  return (
    role === 'caption' ||
    role === 'search-siglip2' ||
    role === 'siglip2-base-patch16-224' ||
    role === 'qwen3-vl-4b-instruct' ||
    role === 'joycaption-beta-one' ||
    role === 'search-embed-2b' ||
    role === 'qwen3-vl-embedding-2b' ||
    role === 'search-embed-8b' ||
    role === 'qwen3-vl-embedding-8b'
  );
}

/** Автотеги / JoyCaption. `heavy` — уровень поиска Qwen 8b и catalog tier caption; не считаем его автотегами. */
export function isCaptionModelRef(role: string | null | undefined): boolean {
  return role === 'caption' || role === 'joycaption-beta-one' || role === 'qwen3-vl-4b-instruct';
}

/** Identity of an in-flight download: prefer role / modelId, never catalog `tier: heavy`. */
export function resolveProgressModelRef(payload: {
  role?: string | null;
  modelId?: string | null;
  tier?: string | null;
}): string | null {
  if (payload.role) return payload.role;
  if (payload.modelId) return payload.modelId;
  if (payload.tier === 'light') return 'search-siglip2';
  if (payload.tier === 'medium') return 'search-embed-2b';
  if (payload.tier === 'heavy') return null;
  return payload.tier ?? null;
}

function isBenignDownloadError(message: string | undefined): boolean {
  if (!message) return false;
  return /отменен|отменён|abort/i.test(message);
}

function normalizeModelRef(ref: AiModelRef): string {
  if (typeof ref === 'string') return ref;
  return ref.role ?? ref.modelId ?? ref.tier ?? 'search-siglip2';
}

export function resolveAiSetupPhase(status: AiStatus | null, analyzing: boolean): AiSetupPhase {
  if (!status?.enabled) return 'off';
  if (analyzing) return 'analyzing';
  if (!status.setupReady) return 'models';
  return 'ready';
}

type AiSettingsSnapshot = SessionState & { phase: AiSetupPhase };

function buildSnapshot(): AiSettingsSnapshot {
  return {
    ...state,
    phase: resolveAiSetupPhase(state.status, state.analyzing)
  };
}

let cachedSnapshot: AiSettingsSnapshot = buildSnapshot();

function notify(): void {
  cachedSnapshot = buildSnapshot();
  if (subscriberCount === 0) return;
  listeners.forEach((listener) => listener());
}

function patchState(partial: Partial<SessionState>): void {
  state = { ...state, ...partial };
  notify();
}

export function subscribeAiSettings(listener: () => void): () => void {
  subscriberCount += 1;
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0) {
      stopIndexPoll();
      stopDownloadPoll();
      clearIndexProgressFlush();
    }
  };
}

export function getAiSettingsSnapshot(): AiSettingsSnapshot {
  return cachedSnapshot;
}

/** Только для smoke/unit: выставить loading/status без IPC. */
export function patchAiSettingsSnapshotForTests(partial: Partial<SessionState>): void {
  patchState(partial);
}

export function clampPercent(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** Внутри одной фазы процент только растёт — файлы SigLIP 2 не сбрасывают шкалу на 0. */
export function holdMonotonicDownloadPercent(
  previous: number | null,
  next: number | null,
  samePhase: boolean
): number | null {
  if (next == null) return previous;
  if (!samePhase || previous == null) return next;
  return Math.max(previous, next);
}

export function isAiDownloading(snapshot: {
  status: AiStatus | null;
  downloadTier: string | null;
  busy: boolean;
}): boolean {
  return Boolean(
    snapshot.downloadTier ||
      snapshot.status?.download?.role ||
      snapshot.status?.download?.modelId ||
      snapshot.status?.models.some((m) => m.downloading) ||
      (snapshot.busy && snapshot.downloadTier)
  );
}

export function getEffectiveDownload(
  snapshot: Pick<SessionState, 'status' | 'downloadTier' | 'downloadPercent' | 'downloadPhase'>
): {
  tier: string | null;
  percent: number | null;
  phase: DownloadPhase;
} {
  if (snapshot.downloadTier) {
    return {
      tier: snapshot.downloadTier,
      percent: snapshot.downloadPercent,
      phase: snapshot.downloadPhase
    };
  }
  if (snapshot.status?.download) {
    return {
      tier: resolveProgressModelRef(snapshot.status.download),
      percent: snapshot.status.download.percent,
      phase: snapshot.status.download.phase
    };
  }
  const fromModels = snapshot.status?.models.find((m) => m.downloading);
  if (fromModels) {
    return {
      tier: fromModels.role ?? fromModels.tier ?? null,
      percent: fromModels.progressPercent,
      phase: 'model'
    };
  }
  return { tier: null, percent: null, phase: null };
}

function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return Math.round(mb).toLocaleString('ru-RU');
  if (mb >= 10) return mb.toFixed(1).replace('.', ',');
  return mb.toFixed(1).replace('.', ',');
}

export type DownloadSpeedSample = { at: number; bytes: number };

/** Окно ≥0.4 с: частые IPC-чанки не должны сбрасывать замер, иначе скорость никогда не появится. */
export function advanceDownloadSpeed(input: {
  sample: DownloadSpeedSample | null;
  speedMbps: number | null;
  now: number;
  bytesReceived: number;
  minIntervalSec?: number;
}): { sample: DownloadSpeedSample; speedMbps: number | null } {
  const minIntervalSec = input.minIntervalSec ?? 0.4;
  if (!input.sample) {
    return { sample: { at: input.now, bytes: input.bytesReceived }, speedMbps: input.speedMbps };
  }
  const dt = (input.now - input.sample.at) / 1000;
  const db = input.bytesReceived - input.sample.bytes;
  if (db < 0) {
    return { sample: { at: input.now, bytes: input.bytesReceived }, speedMbps: input.speedMbps };
  }
  if (dt < minIntervalSec) {
    return { sample: input.sample, speedMbps: input.speedMbps };
  }
  const mbps = db / (1024 * 1024) / dt;
  const speedMbps = input.speedMbps == null ? mbps : input.speedMbps * 0.65 + mbps * 0.35;
  return { sample: { at: input.now, bytes: input.bytesReceived }, speedMbps };
}

function updateDownloadSpeed(bytesReceived: number | null | undefined): void {
  if (bytesReceived == null || !Number.isFinite(bytesReceived)) return;
  const next = advanceDownloadSpeed({
    sample: lastDownloadSpeedSample,
    speedMbps: smoothedDownloadSpeedMbps,
    now: Date.now(),
    bytesReceived
  });
  lastDownloadSpeedSample = next.sample;
  smoothedDownloadSpeedMbps = next.speedMbps;
}

export function formatDownloadSubtitle(snapshot: ReturnType<typeof getAiSettingsSnapshot>): string | null {
  const received = snapshot.downloadBytesReceived;
  const total = snapshot.downloadBytesTotal;
  if (received == null) return null;
  const totalPart = total != null ? `${formatMb(received)}/${formatMb(total)} Мб` : `${formatMb(received)} Мб`;
  if (smoothedDownloadSpeedMbps != null && smoothedDownloadSpeedMbps > 0.05) {
    return `${totalPart} (${smoothedDownloadSpeedMbps.toFixed(1).replace('.', ',')} Мб/с)`;
  }
  return totalPart;
}

/** Значение скорости для карточки модели: «512 Кб/с». */
export function formatDownloadSpeedLabel(
  mbps: number | null | undefined,
  opts?: { paused?: boolean; phase?: DownloadPhase }
): string | null {
  if (opts?.paused) return null;
  if (opts?.phase === 'runtime' || opts?.phase === 'finalize') return null;
  if (mbps == null || !Number.isFinite(mbps) || mbps <= 0) return null;
  const kbPerSec = mbps * 1024;
  if (kbPerSec < 1) return null;
  if (kbPerSec < 1024) {
    return `${Math.round(kbPerSec)} Кб/с`;
  }
  const mbPerSec = kbPerSec / 1024;
  const mbText =
    mbPerSec >= 10 ? String(Math.round(mbPerSec)) : mbPerSec.toFixed(1).replace('.', ',');
  return `${mbText} Мб/с`;
}

export function resolveDownloadPercent(snapshot: ReturnType<typeof getAiSettingsSnapshot>): number {
  const download = getEffectiveDownload(snapshot);
  return clampPercent(download.percent) ?? 0;
}

/** Human-readable stage title for the model card progress row. */
export function modelCardProgressTitle(phase: DownloadPhase, paused: boolean): string {
  if (phase === 'runtime') return 'Настройка';
  if (phase === 'finalize') return 'Установка';
  if (paused) return 'Скачивание на паузе';
  return 'Идёт скачивание';
}

/**
 * Single 0–100 progress for the model card: runtime → model → finalize
 * without resetting the bar on each phase.
 */
export function resolveModelCardProgress(
  snapshot: ReturnType<typeof getAiSettingsSnapshot>
): { title: string; percent: number; speedLabel: string | null } | null {
  if (snapshot.testingTier) return null;
  const download = getEffectiveDownload(snapshot);
  if (!download.tier && !isAiDownloading(snapshot)) return null;
  const ui = computeDownloadUi(download.phase, download.percent, {
    waitingCuda: Boolean(snapshot.cudaPrompt),
    updating: snapshot.downloadOperation === 'update',
    reserveRuntimeBand: snapshot.downloadReserveRuntimeBand
  });
  return {
    title: modelCardProgressTitle(download.phase, snapshot.downloadPaused),
    percent: ui.overallPercent,
    speedLabel: formatDownloadSpeedLabel(smoothedDownloadSpeedMbps, {
      paused: snapshot.downloadPaused,
      phase: download.phase
    })
  };
}

export function resolveDownloadStatus(snapshot: ReturnType<typeof getAiSettingsSnapshot>): {
  visible: boolean;
  percent: number;
  subtitle: string | null;
  paused: boolean;
} | null {
  if (snapshot.testingTier || snapshot.cudaPrompt) return null;
  const download = getEffectiveDownload(snapshot);
  if (!download.tier && !isAiDownloading(snapshot)) return null;
  if (download.phase === 'finalize') return null;
  const ui = computeDownloadUi(download.phase, download.percent, {
    updating: snapshot.downloadOperation === 'update',
    reserveRuntimeBand: snapshot.downloadReserveRuntimeBand
  });
  return {
    visible: true,
    percent: ui.overallPercent,
    subtitle: formatDownloadSubtitle(snapshot),
    paused: snapshot.downloadPaused
  };
}

export function resolveInstallStatus(snapshot: ReturnType<typeof getAiSettingsSnapshot>): {
  visible: boolean;
  percent: number;
} | null {
  const download = getEffectiveDownload(snapshot);
  if (!download.tier || download.phase !== 'finalize') return null;
  const ui = computeDownloadUi(download.phase, download.percent, {
    reserveRuntimeBand: snapshot.downloadReserveRuntimeBand
  });
  return { visible: true, percent: ui.overallPercent };
}

function recordIndexEtaHint(indexed: number, total: number): string | null {
  if (total <= 0 || indexed <= 0 || indexed >= total) return null;
  const now = Date.now();
  indexEtaSamples.push({ at: now, indexed });
  indexEtaSamples = indexEtaSamples.filter((s) => now - s.at <= 20_000);
  if (indexEtaSamples.length < 2) return null;
  const first = indexEtaSamples[0];
  const last = indexEtaSamples[indexEtaSamples.length - 1];
  const dt = (last.at - first.at) / 1000;
  const di = last.indexed - first.indexed;
  if (dt <= 0 || di <= 0) return null;
  const remaining = total - indexed;
  const etaSec = Math.round((remaining / di) * dt);
  if (etaSec < 60) return 'менее минуты';
  return `${Math.max(1, Math.round(etaSec / 60))} мин`;
}

function clearIndexProgressFlush(): void {
  if (indexProgressFlushTimer) {
    clearTimeout(indexProgressFlushTimer);
    indexProgressFlushTimer = null;
  }
  pendingIndexProgress = null;
}

function applyIndexProgress(payload: IndexProgressPayload): void {
  const running = payload.running ?? payload.done < payload.total;
  let nextEtaHint = state.indexEtaHint;
  if (running) {
    if (!state.status?.index.paused) {
      const computed = recordIndexEtaHint(payload.done, payload.total);
      if (computed) nextEtaHint = computed;
    }
  } else {
    nextEtaHint = null;
  }

  patchState({
    indexEtaHint: nextEtaHint,
    status: state.status
      ? {
          ...state.status,
          index: {
            ...state.status.index,
            indexed: payload.done,
            total: payload.total,
            running,
            currentCardId: payload.currentCardId ?? state.status.index.currentCardId,
            currentCardProgress:
              payload.currentCardProgress == null
                ? state.status.index.currentCardProgress
                : payload.currentCardProgress,
            stage: payload.stage !== undefined ? payload.stage : state.status.index.stage
          },
          lastError: running ? null : state.status.lastError
        }
      : state.status
  });

  if (!running) {
    indexEtaSamples = [];
    clearIndexProgressFlush();
  }

  syncIndexPoll(state.status);
}

function flushIndexProgress(force = false): void {
  if (!pendingIndexProgress) return;

  const now = Date.now();
  if (!force && now - lastIndexProgressFlushAt < INDEX_PROGRESS_THROTTLE_MS) {
    if (!indexProgressFlushTimer) {
      indexProgressFlushTimer = setTimeout(() => {
        indexProgressFlushTimer = null;
        flushIndexProgress(true);
      }, INDEX_PROGRESS_THROTTLE_MS - (now - lastIndexProgressFlushAt));
    }
    return;
  }

  const payload = pendingIndexProgress;
  pendingIndexProgress = null;
  lastIndexProgressFlushAt = now;
  if (indexProgressFlushTimer) {
    clearTimeout(indexProgressFlushTimer);
    indexProgressFlushTimer = null;
  }
  applyIndexProgress(payload);
}

function queueIndexProgress(payload: IndexProgressPayload): void {
  pendingIndexProgress = payload;
  const running = payload.running ?? payload.done < payload.total;
  if (!running) {
    flushIndexProgress(true);
    return;
  }
  flushIndexProgress(false);
}

export function resolveIndexStatusLine(snapshot: ReturnType<typeof getAiSettingsSnapshot>): string | null {
  const index = snapshot.status?.index;
  if (!index) return null;
  const stageLabel =
    index.stage === 'embeddings'
      ? 'эмбеддинги'
      : index.stage === 'captions'
        ? 'описания'
        : index.stage === 'art-vectors'
          ? 'векторы художественных признаков'
          : index.stage === 'art'
          ? 'художественный анализ'
          : index.stage === 'tags'
          ? 'теги'
          : null;
  if (index.running) {
    if (index.paused) return stageLabel ? `Индексация на паузе (${stageLabel})…` : 'Индексация на паузе…';
    const pct = index.total > 0 ? Math.round((index.indexed / index.total) * 100) : 0;
    const etaPart = snapshot.indexEtaHint ? ` Осталось примерно ${snapshot.indexEtaHint}.` : '';
    const stagePart = stageLabel ? ` Этап: ${stageLabel}.` : '';
    return `Индексируется ${index.indexed.toLocaleString('ru-RU')} из ${index.total.toLocaleString('ru-RU')} карточек. ${pct}%.${stagePart}${etaPart}`;
  }
  if (index.total > 0 && index.indexed >= index.total && !index.running) {
    if (index.autoTagPending) return `Поиск готов. Автотеги ожидают обработки: ${index.autoTagPending} карточек.`;
    if (index.artFailed) return `Поиск готов. Художественный анализ: отложено ${index.artFailed} карточек.`;
    if (index.artTotal && (index.artIndexed ?? 0) < index.artTotal) {
      return `Поиск готов. Художественный анализ: ${index.artIndexed ?? 0} из ${index.artTotal}${index.artFailed ? `, отложено ${index.artFailed}` : ''}.`;
    }
    if (index.artVectorTotal && (index.artVectorIndexed ?? 0) < index.artVectorTotal) {
      return `Поиск готов. Художественные векторы: ${index.artVectorIndexed ?? 0} из ${index.artVectorTotal}.`;
    }
    if (index.artUnknown || index.artFallback) {
      return `Поиск готов. Художественный анализ: упрощённый — ${index.artFallback ?? 0}, не определено — ${index.artUnknown ?? 0}.`;
    }
    return `Индексирование завершено, всего ${index.total.toLocaleString('ru-RU')} карточек`;
  }
  return null;
}

export function downloadProgressLabel(
  phase: DownloadPhase,
  percent: number | null,
  options?: { waitingCuda?: boolean; updating?: boolean }
): string {
  const value = clampPercent(percent);

  if (options?.waitingCuda) return 'Ожидание выбора CUDA…';
  if (phase === 'runtime') {
    if (value == null) return 'Среда vision…';
    if (value >= 100) return 'Среда vision… готово';
    return `Среда vision… ${value}%`;
  }
  if (phase === 'model') {
    const prefix = options?.updating ? 'Обновление модели…' : 'Модель…';
    if (value == null) return prefix;
    if (value >= 100) return `${prefix} сохранение`;
    return `${prefix} ${value}%`;
  }
  if (phase === 'finalize') {
    return options?.updating ? 'Обновление модели… регистрация' : 'Модель… регистрация';
  }
  if (value == null) return 'Загрузка…';
  return `Загрузка… ${value}%`;
}

export function computeDownloadUi(
  phase: DownloadPhase,
  percent: number | null,
  options?: { waitingCuda?: boolean; updating?: boolean; reserveRuntimeBand?: boolean }
): { label: string; overallPercent: number; indeterminate: boolean } {
  if (options?.waitingCuda) {
    return { label: 'Ожидание выбора CUDA…', overallPercent: 0, indeterminate: true };
  }

  const raw = clampPercent(percent) ?? 0;
  const runtimeWeight = options?.reserveRuntimeBand ? RUNTIME_PROGRESS_WEIGHT : 0;
  const modelSpan = 100 - runtimeWeight - FINALIZE_PROGRESS_WEIGHT;
  let overallPercent = raw;
  if (phase === 'runtime') {
    // While runtime runs, always use the runtime band (0–40), even before the flag is set.
    overallPercent = Math.round((raw * RUNTIME_PROGRESS_WEIGHT) / 100);
  } else if (phase === 'model') {
    overallPercent = runtimeWeight + Math.round((raw * modelSpan) / 100);
  } else if (phase === 'finalize') {
    overallPercent = runtimeWeight + modelSpan + Math.round((raw * FINALIZE_PROGRESS_WEIGHT) / 100);
  }

  return {
    label: downloadProgressLabel(phase, percent, options),
    overallPercent: Math.max(0, Math.min(100, overallPercent)),
    indeterminate: raw === 0 && phase != null && !options?.waitingCuda
  };
}

export function resolveAiActivityMessage(snapshot: ReturnType<typeof getAiSettingsSnapshot>): string | null {
  if (snapshot.cudaPrompt) return 'Выберите вариант ускорения CUDA в модальном окне…';
  if (snapshot.testingTier) {
    const label =
      snapshot.status?.modelCards.find(
        (c) =>
          c.tier === snapshot.testingTier ||
          c.role === snapshot.testingTier ||
          c.modelId === snapshot.testingTier
      )?.label ?? snapshot.testingTier;
    return `Проверка модели: ${label}…`;
  }

  const download = getEffectiveDownload(snapshot);
  if (download.tier) {
    return computeDownloadUi(download.phase, download.percent, {
      waitingCuda: Boolean(snapshot.cudaPrompt),
      updating: snapshot.downloadOperation === 'update',
      reserveRuntimeBand: snapshot.downloadReserveRuntimeBand
    }).label;
  }

  const index = snapshot.status?.index;
  if (index?.running) {
    if (index.paused) return 'Индексация на паузе';
    const cardPercent = clampPercent(index.currentCardProgress);
    const percent =
      index.total > 0 ? Math.max(0, Math.min(100, Math.round((index.indexed / index.total) * 100))) : 0;
    if (index.indexed === 0 && index.currentCardId) {
      if (cardPercent != null && cardPercent <= 45) {
        return `Загрузка модели и подпись к изображению (${cardPercent}%)`;
      }
      if (cardPercent != null) return `Индексация… обработка карточки (${cardPercent}%)`;
      return `Индексация… обработка карточки (${percent}%)`;
    }
    return `Индексация библиотеки… ${percent}%`;
  }

  return null;
}

export function resolveActivityProgress(snapshot: ReturnType<typeof getAiSettingsSnapshot>): {
  visible: boolean;
  label: string;
  percent: number;
  indeterminate: boolean;
} | null {
  if (snapshot.testingTier) return null;

  if (snapshot.cudaPrompt) {
    return {
      visible: true,
      label: 'Ожидание выбора CUDA…',
      percent: 0,
      indeterminate: true
    };
  }

  const download = getEffectiveDownload(snapshot);
  if (download.tier || isAiDownloading(snapshot)) {
    const ui = computeDownloadUi(download.phase, download.percent, {
      waitingCuda: Boolean(snapshot.cudaPrompt),
      updating: snapshot.downloadOperation === 'update',
      reserveRuntimeBand: snapshot.downloadReserveRuntimeBand
    });
    return {
      visible: true,
      label: ui.label,
      percent: ui.overallPercent,
      indeterminate: ui.indeterminate
    };
  }

  const index = snapshot.status?.index;
  if (index?.running) {
    const cardPercent = clampPercent(index.currentCardProgress);
    const percent =
      index.total > 0 ? Math.max(0, Math.min(100, Math.round((index.indexed / index.total) * 100))) : 0;
    const label =
      index.paused
        ? `Индексация на паузе · ${percent}%`
        : index.indexed === 0 && index.currentCardId
          ? cardPercent != null && cardPercent <= 45
            ? `Загрузка модели и подпись · ${cardPercent}%`
            : `Индексация… обработка карточки · ${cardPercent ?? percent}%`
          : `Индексация… ${percent}%`;
    return { visible: true, label, percent, indeterminate: false };
  }

  return null;
}

function clearDownloadSessionFields(): Partial<SessionState> {
  return {
    downloadTier: null,
    downloadPercent: null,
    downloadPhase: null,
    downloadBytesReceived: null,
    downloadBytesTotal: null,
    downloadPaused: false,
    downloadReserveRuntimeBand: false,
    downloadOperation: null
  };
}

function clearDownloadUiState(): Partial<SessionState> {
  if (!state.status) {
    return clearDownloadSessionFields();
  }

  return {
    ...clearDownloadSessionFields(),
    status: {
      ...state.status,
      download: null,
      models: state.status.models.map((model) =>
        model.downloading || model.progressPercent != null
          ? { ...model, downloading: false, progressPercent: null }
          : model
      )
    }
  };
}

function applyAiStatusFromServer(status: AiStatus): Partial<SessionState> {
  const localActive = Boolean(state.busy || state.downloadTier);

  if (status.download && localActive) {
    const samePhase = status.download.phase === state.downloadPhase;
    return {
      status,
      downloadTier: resolveProgressModelRef(status.download),
      downloadPercent: holdMonotonicDownloadPercent(
        state.downloadPercent,
        status.download.percent,
        samePhase
      ),
      downloadPhase: status.download.phase
    };
  }

  if (localActive && state.downloadTier) {
    return { status };
  }

  return {
    ...clearDownloadSessionFields(),
    status: {
      ...status,
      download: null,
      models: status.models.map((model) =>
        model.downloading || model.progressPercent != null
          ? { ...model, downloading: false, progressPercent: null }
          : model
      )
    }
  };
}

function startDownloadPoll(): void {
  if (downloadPollTimer) return;
  downloadPollTimer = setInterval(() => {
    void refreshAiSettings();
  }, 1500);
}

function stopDownloadPoll(): void {
  if (!downloadPollTimer) return;
  clearInterval(downloadPollTimer);
  downloadPollTimer = null;
}

function stopIndexPoll(): void {
  if (!indexPollTimer) return;
  clearInterval(indexPollTimer);
  indexPollTimer = null;
}

function syncIndexPoll(status: AiStatus | null): void {
  if (status?.index.running) {
    if (indexPollTimer) return;
    indexPollTimer = setInterval(() => {
      void refreshIndexStatusLightweight();
    }, INDEX_FALLBACK_POLL_MS);
    return;
  }
  stopIndexPoll();
}

async function refreshIndexStatusLightweight(): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiGetIndexStatus || !state.status) return;

  const index = (await arc.aiGetIndexStatus()) as AiIndexStatus;
  patchState({
    status: {
      ...state.status,
      index
    },
    indexEtaHint: index.running && !index.paused ? state.indexEtaHint : null
  });
  if (!index.running) {
    indexEtaSamples = [];
    stopIndexPoll();
  }
}

function syncDownloadPoll(): void {
  if (isAiDownloading(state) || state.status?.download) {
    startDownloadPoll();
  } else {
    stopDownloadPoll();
  }
}

export async function refreshAiSettings(): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiGetStatus) {
    patchState({ loading: false });
    return;
  }

  if (arc.aiDetectHardware) {
    await arc.aiDetectHardware();
  }

  const next = (await arc.aiGetStatus()) as AiStatus;
  patchState({
    loading: false,
    ...applyAiStatusFromServer(next)
  });
  syncDownloadPoll();
  syncIndexPoll(next);
}

function waitForNextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

function shouldOfferCudaInstall(status: AiStatus | null | undefined): boolean {
  if (!status) return false;
  if (status.hardware.platform !== 'win32') return false;
  if (status.llamaRuntime.cudaInstalled) return false;
  if (status.hardware.hasNvidiaGpu) return true;
  return Boolean(status.hardware.gpuName && /nvidia/i.test(status.hardware.gpuName));
}

function askCudaInstall(tier: string): Promise<boolean> {
  return new Promise((resolve) => {
    stopDownloadPoll();
    cudaPromptResolver = resolve;
    patchState({
      cudaPrompt: {
        tier,
        onConfirm: () => {
          cudaPromptResolver?.(true);
          cudaPromptResolver = null;
          patchState({ cudaPrompt: null });
          syncDownloadPoll();
        },
        onCancel: () => {
          cudaPromptResolver?.(false);
          cudaPromptResolver = null;
          patchState({ cudaPrompt: null });
          syncDownloadPoll();
        }
      }
    });
  });
}

async function downloadLlamaRuntime(
  tier: string,
  variant: 'cpu' | 'cuda'
): Promise<{ ok: boolean; error?: string }> {
  const arc = window.arc;
  if (!arc?.aiDownloadLlamaRuntime) {
    return { ok: false, error: 'Загрузка среды vision недоступна.' };
  }
  patchState({ downloadPhase: 'runtime', downloadReserveRuntimeBand: true });
  syncDownloadPoll();
  const res = await arc.aiDownloadLlamaRuntime({ variant, role: tier, tier });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

async function offerCudaRuntimeIfNeeded(tier: string): Promise<{ ok: boolean; error?: string }> {
  const arc = window.arc;
  // Refresh GPU flags before deciding on CUDA offer (nvidia-smi / deep detect).
  if (arc?.aiDetectHardware) {
    await arc.aiDetectHardware();
  }
  const currentStatus = (await arc?.aiGetStatus?.()) as AiStatus | undefined;
  if (!shouldOfferCudaInstall(currentStatus)) return { ok: true };

  const result = await downloadLlamaRuntime(tier, 'cuda');
  if (!result.ok) {
    notifyAiAlert('Не удалось установить ускорение GPU; будет использован процессор.', 'warning');
  }
  return { ok: true };
}

async function downloadVisionModel(tier: string): Promise<{ ok: boolean; error?: string }> {
  const arc = window.arc;
  if (!arc?.aiDownloadModel) {
    return { ok: false, error: 'Загрузка модели недоступна.' };
  }

  patchState({ downloadTier: tier, downloadPercent: 0, downloadPhase: 'runtime' });
  syncDownloadPoll();

  const runtimeRes = await offerCudaRuntimeIfNeeded(tier);
  if (!runtimeRes.ok) return runtimeRes;

  const res = await arc.aiDownloadModel(tier);
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

export function initAiSettingsSession(): void {
  if (sessionInitialized) return;
  sessionInitialized = true;

  const arc = window.arc;
  if (!arc) return;

  arc.onAiDownloadProgress?.((payload) => {
    const { percent, phase, bytesReceived, bytesTotal } = payload;
    const role = resolveProgressModelRef(payload);
    const phaseChanged = phase != null && phase !== state.downloadPhase;
    if (phaseChanged) {
      lastDownloadSpeedSample = null;
      smoothedDownloadSpeedMbps = null;
    }
    // Progress from main can arrive before renderer sets busy/downloadTier.
    updateDownloadSpeed(bytesReceived);
    const nextPercent = holdMonotonicDownloadPercent(
      state.downloadPercent,
      clampPercent(percent),
      !phaseChanged
    );
    patchState({
      busy: true,
      downloadTier: role,
      downloadPercent: nextPercent,
      downloadPhase: phase ?? state.downloadPhase ?? 'model',
      downloadBytesReceived: bytesReceived ?? (phaseChanged ? null : state.downloadBytesReceived),
      downloadBytesTotal: bytesTotal ?? (phaseChanged ? null : state.downloadBytesTotal),
      ...(phase === 'runtime' ? { downloadReserveRuntimeBand: true } : {})
    });
    syncDownloadPoll();
  });

  arc.onAiDownloadComplete?.(() => {
    patchState({
      busy: false,
      ...clearDownloadUiState()
    });
    lastDownloadSpeedSample = null;
    smoothedDownloadSpeedMbps = null;
    syncDownloadPoll();
    void refreshAiSettings();
  });

  arc.onAiIndexProgress?.(({ done, total, running, currentCardId, currentCardProgress, stage }) => {
    queueIndexProgress({ done, total, running, currentCardId, currentCardProgress, stage });
  });

  arc.onAiIndexComplete?.((payload) => {
    const indexed = typeof payload?.indexed === 'number' ? payload.indexed : state.status?.index.indexed ?? 0;
    const total = typeof payload?.total === 'number' ? payload.total : state.status?.index.total ?? 0;
    indexEtaSamples = [];
    patchState({ indexEtaHint: null });
    notifyAiAlert(`Индексация завершена: ${indexed} из ${total} карточек.`, 'success');
    void refreshAiSettings();
  });

  arc.onAiError?.(({ message, fallback }) => {
    notifyAiAlert(
      fallback
        ? `${message}. Попробуйте лёгкую модель или проверьте подключение к Hugging Face.`
        : message,
      'warning'
    );
    patchState({
      busy: false,
      ...clearDownloadUiState()
    });
    lastDownloadSpeedSample = null;
    smoothedDownloadSpeedMbps = null;
    syncDownloadPoll();
    void refreshAiSettings();
  });
}

export async function setRerankerEnabled(rerankerEnabled: boolean): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiSetEnabled || state.busy) return;
  patchState({ busy: true });
  try {
    const next = await arc.aiSetEnabled({ rerankerEnabled });
    patchState(applyAiStatusFromServer(next));
    dispatchAiSetupChanged();
  } catch (error) {
    notifyAiAlert('Не удалось изменить настройку Reranker. ' + String(error), 'warning');
  } finally {
    patchState({ busy: false });
  }
}

export async function setAiEnabled(enabled: boolean): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiSetEnabled) return;

  patchState({ busy: true, analyzing: enabled });
  try {
    const next = (await arc.aiSetEnabled({ searchEnabled: enabled, enabled })) as AiStatus;
    patchState({ ...applyAiStatusFromServer(next) });
    await patchAppPreferences({
      aiSemanticSearchEnabled: enabled,
      aiSearchEnabled: enabled
    });
    dispatchAiSetupChanged();
    if (enabled) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await refreshAiSettings();
    }
  } finally {
    patchState({ analyzing: false, busy: false });
    syncDownloadPoll();
    syncIndexPoll(state.status);
  }
}


export async function downloadAiModel(ref: AiModelRef): Promise<boolean> {
  const arc = window.arc;
  if (!arc?.aiDownloadModel) return false;
  const tier = normalizeModelRef(ref);
  let installed = false;

  if (state.testingTier) {
    notifyAiAlert('Дождитесь окончания проверки модели.', 'warning');
    return false;
  }
  if (isAiDownloading(state) || state.downloadOperation) {
    notifyAiAlert('Дождитесь окончания скачивания.', 'warning');
    return false;
  }
  logAiModelClient('renderer: запрошена установка', { tier });

  patchState({
    busy: true,
    downloadTier: tier,
    downloadPercent: 0,
    downloadPhase: isVisionRole(tier) ? 'runtime' : 'model',
    downloadOperation: 'install'
  });
  syncDownloadPoll();

  try {
    let ok = false;
    let error: string | undefined;

    if (isVisionRole(tier)) {
      const res = await downloadVisionModel(tier);
      ok = res.ok;
      error = res.error;
    } else {
      const res = await arc.aiDownloadModel(tier);
      ok = res.ok;
      error = res.ok ? undefined : res.error;
    }

    if (!ok) {
      if (!isBenignDownloadError(error)) {
        notifyAiAlert(error || 'Не удалось скачать модель.', 'warning');
      }
    } else {
      installed = true;
      patchState({
        ...clearDownloadUiState()
      });
      notifyAiAlert('Модель установлена.', 'success');
      if (isCaptionModelRef(tier)) {
        void patchAppPreferences({ aiAutoTagModelInstalled: true });
      }
      if (
        tier === 'search-siglip2' ||
        tier === 'light' ||
        tier === 'siglip2-base-patch16-224' ||
        tier === 'search-embed-2b' ||
        tier === 'qwen3-vl-embedding-2b' ||
        tier === 'search-embed-8b' ||
        tier === 'qwen3-vl-embedding-8b'
      ) {
        const modelId =
          tier === 'search-siglip2' || tier === 'light'
            ? 'siglip2-base-patch16-224'
            : tier === 'search-embed-2b'
              ? 'qwen3-vl-embedding-2b'
              : tier === 'search-embed-8b'
                ? 'qwen3-vl-embedding-8b'
                : tier;
        void patchAppPreferences({
          aiSearchModelId: modelId as 'siglip2-base-patch16-224' | 'qwen3-vl-embedding-2b' | 'qwen3-vl-embedding-8b',
          aiSearchEnabled: true,
          aiSemanticSearchEnabled: true
        });
      }
    }
  } finally {
    patchState({
      busy: false,
      ...clearDownloadUiState()
    });
    lastDownloadSpeedSample = null;
    smoothedDownloadSpeedMbps = null;
    syncDownloadPoll();
    void refreshAiSettings();
  }
  return installed;
}

export async function deleteAiModel(ref: AiModelRef): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiDeleteModel) return;
  const tier = normalizeModelRef(ref);

  if (isAiDownloading(state) || state.downloadOperation) {
    notifyAiAlert('Дождитесь окончания скачивания.', 'warning');
    return;
  }
  if (state.busy) {
    notifyAiAlert('Дождитесь окончания текущей операции.', 'warning');
    return;
  }

  logAiModelClient('renderer: запрошено удаление', { tier });
  patchState({ busy: true });
  try {
    const next = (await arc.aiDeleteModel(tier)) as AiStatus;
    patchState({ status: next });
    if (isCaptionModelRef(tier)) {
      await patchAppPreferences({ aiAutoTagModelInstalled: false });
    }
    notifyAiAlert('Модель удалена.', 'info');
    dispatchAiSetupChanged();
  } catch (err) {
    notifyAiAlert(err instanceof Error ? err.message : 'Не удалось удалить модель.', 'warning');
  } finally {
    patchState({ busy: false });
  }
}

export async function testAiModel(ref: AiModelRef): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiTestModel) return;
  const tier = normalizeModelRef(ref);

  if (isAiDownloading(state) || state.downloadOperation) {
    notifyAiAlert('Дождитесь окончания скачивания.', 'warning');
    return;
  }
  if (state.testingTier) {
    notifyAiAlert('Проверка уже выполняется.', 'warning');
    return;
  }

  patchState({ testingTier: tier });
  try {
    const res = await arc.aiTestModel(tier);
    notifyAiAlert(res.message, res.ok ? 'success' : 'danger');
  } catch (err) {
    notifyAiAlert(err instanceof Error ? err.message : 'Не удалось проверить модель.', 'danger');
  } finally {
    patchState({ testingTier: null });
  }
}

export async function setActiveAiModel(ref: AiModelRef): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiSetActiveModel) return;
  const tier = normalizeModelRef(ref);
  const previous = state.status?.activeSearchModelId;
  patchState({ busy: true });
  try {
    const next = (await arc.aiSetActiveModel(tier)) as AiStatus;
    patchState({ status: next });
    dispatchAiSetupChanged();
    if (previous && next.activeSearchModelId && previous !== next.activeSearchModelId) {
      notifyAiAlert('Модель переключена. Индексация продолжится для карточек без индекса этой модели.', 'info');
    }
  } finally {
    patchState({ busy: false });
  }
}

export async function reindexAiLibrary(): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiReindex) return;

  patchState({
    busy: true,
    indexEtaHint: null,
    status: state.status
      ? {
          ...state.status,
          index: { ...state.status.index, running: true, paused: false }
        }
      : state.status
  });
  indexEtaSamples = [];
  syncIndexPoll(state.status);

  try {
    await arc.aiReindex();
  } catch (err) {
    notifyAiAlert(err instanceof Error ? err.message : 'Не удалось запустить индексацию.', 'warning');
  } finally {
    patchState({ busy: false });
  }
}

export async function pauseAiIndex(): Promise<void> {
  await window.arc?.aiPauseIndex?.();
  await refreshAiSettings();
}

export async function resumeAiIndex(): Promise<void> {
  await window.arc?.aiResumeIndex?.();
  await refreshAiSettings();
}

let resourcePresetRequestId = 0;
let searchStrictnessRequestId = 0;

export async function updateAiResourcePreset(resourcePreset: number): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiSetEnabled) return;

  const requestId = ++resourcePresetRequestId;
  if (state.status) {
    patchState({
      status: {
        ...state.status,
        resourcePreset,
        resources: { ...state.status.resources }
      }
    });
  }

  const next = (await arc.aiSetEnabled({ resourcePreset })) as AiStatus;
  if (requestId !== resourcePresetRequestId) return;
  patchState({ status: next });
}

export async function updateAiSearchStrictness(searchStrictness: number): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiSetEnabled) return;

  const requestId = ++searchStrictnessRequestId;
  if (state.status) {
    patchState({ status: { ...state.status, searchStrictness } });
  }

  const next = (await arc.aiSetEnabled({ searchStrictness })) as AiStatus;
  if (requestId !== searchStrictnessRequestId) return;
  patchState({ status: next });
}

export async function updateAiModel(ref: AiModelRef): Promise<void> {
  const arc = window.arc;
  if (!arc?.aiUpdateModel) return;
  const tier = normalizeModelRef(ref);

  if (state.testingTier) {
    notifyAiAlert('Дождитесь окончания проверки модели.', 'warning');
    return;
  }
  if (isAiDownloading(state) || state.downloadOperation) {
    notifyAiAlert('Дождитесь окончания скачивания.', 'warning');
    return;
  }

  patchState({
    busy: true,
    downloadTier: tier,
    downloadPercent: 0,
    downloadPhase: isVisionRole(tier) ? 'runtime' : 'model',
    downloadOperation: 'update'
  });
  syncDownloadPoll();

  try {
    let res: { ok: boolean; error?: string };
    if (isVisionRole(tier)) {
      const runtimeRes = await offerCudaRuntimeIfNeeded(tier);
      if (!runtimeRes.ok) {
        res = runtimeRes;
      } else {
        const updateRes = await arc.aiUpdateModel(tier);
        res = updateRes.ok ? { ok: true } : { ok: false, error: updateRes.error };
      }
    } else {
      const updateRes = await arc.aiUpdateModel(tier);
      res = updateRes.ok ? { ok: true } : { ok: false, error: updateRes.error };
    }

    if (!res.ok) {
      if (!isBenignDownloadError(res.error)) {
        notifyAiAlert(res.error || 'Не удалось обновить модель.', 'warning');
      }
    } else {
      patchState({
        ...clearDownloadUiState()
      });
      notifyAiAlert('Модель обновлена. Индекс библиотеки сохранён.', 'success');
    }
  } finally {
    patchState({
      busy: false,
      ...clearDownloadUiState()
    });
    lastDownloadSpeedSample = null;
    smoothedDownloadSpeedMbps = null;
    syncDownloadPoll();
    void refreshAiSettings();
  }
}

export async function cancelAiDownload(): Promise<void> {
  await window.arc?.aiCancelDownload?.();
  patchState({
    ...clearDownloadUiState(),
    busy: false
  });
  lastDownloadSpeedSample = null;
  smoothedDownloadSpeedMbps = null;
  syncDownloadPoll();
  void refreshAiSettings();
}

export async function pauseAiDownload(): Promise<void> {
  await window.arc?.aiPauseDownload?.();
  patchState({ downloadPaused: true });
}

export async function resumeAiDownload(): Promise<void> {
  await window.arc?.aiResumeDownload?.();
  patchState({ downloadPaused: false });
}

export function isActiveModelInstalled(status: AiStatus | null): boolean {
  if (!status) return false;
  if (status.activeSearchModelId) {
    const byModel = status.models.find((m) => m.modelId === status.activeSearchModelId);
    if (byModel) return Boolean(byModel.installed);
  }
  // Legacy fallback: light = SigLIP 2 only (do not treat caption/heavy as "search ready").
  if (status.activeTier === 'light') {
    return Boolean(
      status.models.find((m) => m.role === 'search-siglip2' || m.modelId === 'siglip2-base-patch16-224')?.installed
    );
  }
  return false;
}

export function isCaptionModelInstalled(status: AiStatus | null): boolean {
  if (!status) return false;
  return Boolean(
    status.models.find((m) => m.role === 'caption' || m.modelId === 'joycaption-beta-one')?.installed
  );
}

export function isSiglipModelInstalled(status: AiStatus | null): boolean {
  if (!status) return false;
  return Boolean(
    status.models.find((m) => m.role === 'search-siglip2' || m.modelId === 'siglip2-base-patch16-224')?.installed
  );
}
