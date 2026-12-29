/**
 * Smoke: монтирует критичные UI-модули через renderToString.
 * Ловит ReferenceError (пропущенный import хука) до ручного теста в Electron.
 */
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { AutoImportSnapshot, AutoImportFolderStatus } from '@arc-main-shared/autoImport';
import { AutoImportNotifications } from '../components/import/AutoImportHost';
import ContextMenuItem from '../components/context-menu/ContextMenuItem';
import ArcToggle from '../components/settings/ArcToggle';
import { refreshAutoImportSnapshot } from '../hooks/useAutoImportSnapshot';
import type { CardRecord } from '../services/db';
import MasonryGrid from '../components/masonry/MasonryGrid';
import GalleryCardTile from '../components/gallery/GalleryCardTile';
import ToastAlert from '../components/alert/ToastAlert';
import { ErrorBoundary, ErrorScreen } from '../components/error-boundary';
import SearchPanelColorControls from '../components/layout/SearchPanelColorControls';
import CardDetailPreviewOptionsBar from '../components/gallery/CardDetailPreviewOptionsBar';
import SettingsAutoTagPanel from '../pages/settings/panels/SettingsAutoTagPanel';
import SettingsAiSearchPanel from '../pages/settings/panels/SettingsAiSearchPanel';
import { patchAiSettingsSnapshotForTests } from '../pages/settings/settingsAiSession';
import GalleryTrashHeader from '../components/gallery/GalleryTrashHeader';
import NavbarSearchModes from '../components/layout/navbar-search/NavbarSearchModes';

function withBrowserWindowStub(run: () => void): void {
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window: { arc: Record<string, never> } }).window = { arc: {} };
  patchAiSettingsSnapshotForTests({ loading: false });
  try {
    run();
  } finally {
    patchAiSettingsSnapshotForTests({ loading: true });
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, 'window');
    } else {
      (globalThis as { window: unknown }).window = previous;
    }
  }
}

const stubCard: CardRecord = {
  id: 'smoke-card',
  type: 'image',
  addedAt: '2026-01-01T00:00:00.000Z',
  originalRelativePath: 'smoke/card.png',
  thumbRelativePath: 'smoke/thumbs/card_s.webp',
  tagIds: [],
  collectionIds: []
};

const stubVideoCard: CardRecord = {
  id: 'smoke-video',
  type: 'video',
  addedAt: '2026-01-01T00:00:00.000Z',
  originalRelativePath: 'smoke/video.webm',
  thumbRelativePath: 'smoke/thumbs/video_s.webp',
  durationMs: 120_000,
  dominantColorHex: '#c2764e',
  width: 1920,
  height: 256,
  tagIds: [],
  collectionIds: []
};

describe('renderer UI smoke', () => {
  it('auto-import offers new files even when a different folder cannot finish its queue', () => {
    const folder: AutoImportFolderStatus = {
      id: 'waiting', path: 'D:/waiting', enabled: false, tagIds: [], collectionIds: [],
      sourceAction: 'keep', available: false, pending: 0, pendingBytes: 0, pendingToken: '',
      pendingNames: [], queued: 1, imported: 0, failed: 0, blocked: 0, sourceErrors: 0, invalidAssignment: false,
      reviewDeferred: false, errorCount: 0, activeErrorCount: 0, scanErrors: 0
    };
    const snapshot: AutoImportSnapshot = {
      libraryId: 'smoke', enabled: true, paused: false, scanning: false, running: false,
      folders: [folder, { ...folder, id: 'ready', available: true, enabled: true,
        path: 'D:/ready', queued: 0, pending: 2 }],
      freeBytes: null, sourceRequests: [], recentErrors: [], waitingForSpace: false, errorCount: 0, activeErrorCount: 0,
      progress: { current: 0, total: 1 }
    };
    const html = renderToString(<AutoImportNotifications snapshot={snapshot} />);
    expect(html).toContain('Ожидание папки…');
    expect(html).toContain('Пауза');
    expect(html).toContain('В папках автоимпорта найдено');
    const disabled = renderToString(<AutoImportNotifications snapshot={{ ...snapshot, enabled: false }} />);
    expect(disabled).toContain('Автоимпорт приостановлен');
    expect(disabled).not.toContain('В папках автоимпорта найдено');
    const paused = renderToString(<AutoImportNotifications snapshot={{ ...snapshot, paused: true, progress: { current: 1, total: 3 } }} />);
    expect(paused).toContain('Продолжить');
    expect(paused).toContain('Пауза');
    expect(paused).not.toContain('В папках автоимпорта найдено');
    const deferred = renderToString(<AutoImportNotifications snapshot={{
      ...snapshot, progress: null, folders: [
        { ...folder, enabled: true, available: true, pending: 5, reviewDeferred: true },
        { ...folder, id: 'ready', enabled: true, available: true, queued: 0, pending: 2 }
      ]
    }} />);
    expect(deferred).toContain('2');
    expect(deferred).toContain('файла');
    expect(deferred).not.toContain('5 файлов');
  });

  it('auto-import controls expose semantic destructive and disabled states', () => {
    const html = renderToString(<>
      <ContextMenuItem label="Убрать из автоимпорта" variant="danger" />
      <ArcToggle pressed={false} aria-label="Отслеживать папку" />
      <ArcToggle pressed disabled />
    </>);
    expect(html).toContain('context-menu__item--danger');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('arc-toggle--on arc-toggle--disabled');
    expect(html).toContain('disabled=""');
  });

  it('waits for the newest snapshot when an action completes during an earlier snapshot request', async () => {
    let finish!: (value: null) => void;
    const initialRequest = new Promise<null>((resolve) => { finish = resolve; });
    const api = vi.fn().mockReturnValueOnce(initialRequest).mockResolvedValue(null);
    const previousWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window: unknown }).window = { arc: { autoImportSnapshot: api } };
    try {
      const first = refreshAutoImportSnapshot();
      await Promise.resolve();
      const afterAction = refreshAutoImportSnapshot();
      expect(afterAction).toBe(first);
      finish(null);
      await afterAction;
      expect(api).toHaveBeenCalledTimes(2);
    } finally {
      if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
      else (globalThis as { window: unknown }).window = previousWindow;
    }
  });

  it('GalleryTrashHeader renders without throw', () => {
    withBrowserWindowStub(() => {
      expect(() =>
        renderToString(
          <MemoryRouter initialEntries={['/gallery?lib=trash']}>
            <GalleryTrashHeader />
          </MemoryRouter>
        )
      ).not.toThrow();
    });
  });

  it('MasonryGrid renders without throw', () => {
    expect(() =>
      renderToString(<MasonryGrid items={[]} renderItem={() => null} />)
    ).not.toThrow();
  });

  it('GalleryCardTile renders without throw', () => {
    expect(() =>
      renderToString(<GalleryCardTile card={stubCard} onCardClick={() => undefined} />)
    ).not.toThrow();
  });

  it('GalleryCardTile video card renders without throw', () => {
    const html = renderToString(
      <GalleryCardTile
        card={stubVideoCard}
        gridSize="m"
        onCardClick={() => undefined}
        onFindSimilar={() => undefined}
        moodboardEnabled
        onToggleMoodboard={() => undefined}
      />
    );
    expect(html).toContain('arc-gallery-card-video-timeline');
  });

  it('GalleryCardTile in moodboard renders overlay markup', () => {
    const html = renderToString(
      <GalleryCardTile
        card={stubCard}
        inMoodboard
        onCardClick={() => undefined}
        moodboardEnabled
        onToggleMoodboard={() => undefined}
      />
    );
    expect(html).toContain('arc-gallery-card-selection-ring');
    expect(html).toContain('arc-gallery-card-shade');
    expect(html).toContain('arc-gallery-card-overlay');
  });

  it('ToastAlert renders without throw', () => {
    expect(() =>
      renderToString(<ToastAlert message="Smoke test" onClose={() => undefined} />)
    ).not.toThrow();
  });

  it('ErrorScreen renders crash copy and details', () => {
    const html = renderToString(
      <MemoryRouter>
        <ErrorScreen error={new Error('smoke-crash')} />
      </MemoryRouter>
    );
    expect(html).toContain('Что-то пошло не так');
    expect(html).toContain('Перезагрузить');
    expect(html).not.toContain('Сообщить о проблеме');
    expect(html).toContain('Скопировать в буфер');
    expect(html).toContain('smoke-crash');
  });

  it('ErrorBoundary passes through healthy children', () => {
    const html = renderToString(
      <ErrorBoundary>
        <div data-ok="1">healthy</div>
      </ErrorBoundary>
    );
    expect(html).toContain('healthy');
    expect(html).not.toContain('Что-то пошло не так');
  });

  it('ErrorBoundary getDerivedStateFromError maps thrown error to state', () => {
    const state = ErrorBoundary.getDerivedStateFromError(new Error('boundary-smoke'));
    expect(state.error?.message).toBe('boundary-smoke');
  });

  it('SearchPanelColorControls renders Pantone nearest-match chips', () => {
    const html = renderToString(
      <SearchPanelColorControls
        colorHex="#E4002B"
        tolerance={20}
        onColorChange={() => undefined}
        onToleranceChange={() => undefined}
        pantoneMode
      />
    );
    expect(html).toContain('arc-pantone-chip');
    expect(html).toContain('Ближайшие совпадения');
    expect(html).toContain('Solid Coated');
  });

  it('SearchPanelColorControls renders eyedropper control', () => {
    const html = renderToString(
      <SearchPanelColorControls
        colorHex="#E3B81A"
        tolerance={20}
        onColorChange={() => undefined}
        onToleranceChange={() => undefined}
        onEyedropper={() => undefined}
      />
    );
    expect(html).toContain('arc-icon-eyedropper');
    expect(html).toContain('Пипетка');
  });

  it('CardDetailPreviewOptionsBar renders queue toggle and zoom controls', () => {
    const html = renderToString(
      <CardDetailPreviewOptionsBar
        card={stubCard}
        naturalSize={{ width: 1920, height: 1080 }}
        displayScalePct={100}
        isFitActive
        isActualActive={false}
        showQueueToggle
        queueOpen={false}
        onQueueToggle={() => undefined}
        onInfoClick={() => undefined}
        onFitClick={() => undefined}
        onActualClick={() => undefined}
        onZoomOut={() => undefined}
        onZoomIn={() => undefined}
        onDisplayPctChange={() => undefined}
      />
    );
    expect(html).toContain('arc-card-detail-preview-options');
    expect(html).toContain('arc-icon-gallery-thumbnails');
    expect(html).toContain('Показать очередь');
    expect(html).toContain('btn-group btn-group-ds');
    expect(html).toContain('arc-icon-aspect-ratio');
    expect(html).toContain('arc-icon-actual-size');
    expect(html).toContain('aria-label="Уменьшить"');
  });

  it('SettingsAutoTagPanel renders without throw', () => {
    withBrowserWindowStub(() => {
      expect(() => renderToString(<SettingsAutoTagPanel />)).not.toThrow();
    });
  });


  it('SettingsAiSearchPanel renders without throw', () => {
    withBrowserWindowStub(() => {
      patchAiSettingsSnapshotForTests({
        loading: false,
        status: {
          enabled: true,
          activeSearchModelId: null,
          activeTier: 'light',
          activeModelId: null,
          hardware: {
            platform: 'win32',
            cpuCores: 8,
            cpuModel: 'test',
            cpuFrequencyGhz: 3,
            totalMemoryMb: 16384,
            hasGpu: false,
            hasNvidiaGpu: false,
            gpuName: null,
            estimatedVramMb: null,
            recommendedTier: 'light',
            recommendedSearchModelId: 'siglip2-base-patch16-224'
          },
          supportedSearchModelIds: ['siglip2-base-patch16-224'],
          supportedTiers: ['light'],
          searchModelCards: [],
          captionModelCard: {
            role: 'caption',
            modelId: 'joycaption-beta-one',
            label: 'JoyCaption',
            description: '',
            sizeLabel: '',
            minRamMb: 0,
            supported: true
          },
          modelCards: [],
          resources: { threads: 4, gpuLayers: 0, maxRamMb: 4096 },
          resourcePreset: 50,
          searchStrictness: 50,
          rerankerEnabled: false,
          rerankerInstalled: false,
          autoTagEnabled: false,
          autoTagVolume: 50,
          autoTagPrecision: 50,
          autoTagCatalogMode: 'reuse',
          autoTagOnImport: false,
          index: {
            indexed: 0,
            total: 0,
            running: false,
            paused: false,
            currentCardId: null,
            currentCardProgress: null
          },
          models: [],
          llamaRuntime: { cpuInstalled: false, cudaInstalled: false, release: '' },
          download: null,
          lastError: null,
          setupReady: false
        }
      });
      expect(() =>
        renderToString(
          <MemoryRouter>
            <SettingsAiSearchPanel />
          </MemoryRouter>
        )
      ).not.toThrow();
    });
  });

  it('NavbarSearchModes renders all four tabs when AI is not ready', () => {
    withBrowserWindowStub(() => {
      const html = renderToString(
        <MemoryRouter>
          <NavbarSearchModes
            mode="tags"
            aiModesReady={false}
            onModeChange={() => undefined}
          />
        </MemoryRouter>
      );
      expect(html).toContain('aria-label="Режим поиска"');
      expect(html).toContain('Семантический поиск доступен после настройки умного поиска');
      expect(html).toContain('Поиск по совпадениям доступен после настройки умного поиска');
      expect(html).toContain('aria-disabled="true"');
      expect(html).not.toContain('в разработке');
    });
  });
});
