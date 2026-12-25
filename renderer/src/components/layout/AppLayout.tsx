import { useEffect } from 'react';
import { Outlet } from 'react-router-dom';
import ArcTopBar from './ArcTopBar';
import TopNavbar from './TopNavbar';
import MaintenanceBanner from './MaintenanceBanner';
import { AppUpdateProvider } from './appUpdateContext';
import LibraryWrapMigrationHost from './LibraryWrapMigrationHost';
import ImportHost from '../import/ImportHost';
import AutoImportHost from '../import/AutoImportHost';
import ExtensionImportHost from '../import/ExtensionImportHost';
import McpCatalogSyncHost from '../import/McpCatalogSyncHost';
import NotificationHost from '../notifications/NotificationHost';
import TrashPurgeHost from '../trash/TrashPurgeHost';
import ScreenshotHost from '../screenshot/ScreenshotHost';
import InterfaceTourHost from '../onboarding/InterfaceTourHost';
import { GalleryFilterProvider } from '../gallery/GalleryFilterContext';
import { GalleryMetaProvider } from '../../context/GalleryMetaContext';
import { initAppPreferencesRuntime } from '../../services/appPreferencesRuntime';
import { useUiThemeSync } from '../../hooks/useUiThemeSync';
import { applyGridSizeToDocument, readGridSize } from '../../layout/gridSizePreference';
import {
  applyGalleryLayoutToDocument,
  readGalleryLayoutMode
} from '../../layout/galleryLayoutPreference';
import { applyTopbarCssVars } from './navbarLayout';
import { isLibraryConfigured } from '../../services/db';
import { GALLERY_FEED_SETTLED_EVENT } from '../gallery/galleryFeedSettled';
import CardSectionsShell from './CardSectionsShell';
import { ArcHistoryNavProvider } from './useArcHistoryNav';
import { ShortcutActionProvider } from '../shortcuts/ShortcutActionContext';
import { AppShortcutsHost, ShortcutImportRegistrar } from '../shortcuts/ShortcutRegistrars';

export default function AppLayout() {
  useUiThemeSync();

  useEffect(() => {
    void initAppPreferencesRuntime();
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    let idle: number | undefined;
    const start = () => {
      if (!disposed) void window.arc?.startDuplicateFileScan?.();
    };
    const schedule = () => {
      window.clearTimeout(timer);
      window.removeEventListener(GALLERY_FEED_SETTLED_EVENT, schedule);
      timer = window.setTimeout(() => {
        if (window.requestIdleCallback) idle = window.requestIdleCallback(start, { timeout: 30000 });
        else start();
      }, 10000);
    };
    void isLibraryConfigured().then((ok) => {
      if (!ok || disposed) return;
      window.addEventListener(GALLERY_FEED_SETTLED_EVENT, schedule, { once: true });
      timer = window.setTimeout(schedule, 120000);
    });
    return () => {
      disposed = true;
      window.removeEventListener(GALLERY_FEED_SETTLED_EVENT, schedule);
      window.clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
  }, []);

  useEffect(() => {
    const body = document.body;
    body.classList.add('arc-navbar-page');
    body.setAttribute('data-elevation', 'default');
    body.setAttribute('data-typo-role', 'primary');
    body.setAttribute('data-typo-state', 'default');
    body.setAttribute('data-btn-size', 'l');
    body.setAttribute('data-input-size', 'l');
    applyGridSizeToDocument(readGridSize());
    applyGalleryLayoutToDocument(readGalleryLayoutMode());
    applyTopbarCssVars();

    return () => {
      body.removeAttribute('data-grid-size');
      body.removeAttribute('data-gallery-layout');
      body.classList.remove('arc-navbar-page');
      body.removeAttribute('data-elevation');
      body.removeAttribute('data-typo-role');
      body.removeAttribute('data-typo-state');
      body.removeAttribute('data-btn-size');
      body.removeAttribute('data-input-size');
    };
  }, []);

  return (
    <AppUpdateProvider>
    <GalleryFilterProvider>
    <GalleryMetaProvider>
    <ArcHistoryNavProvider>
    <ShortcutActionProvider>
    <NotificationHost>
    <TrashPurgeHost />
    <ScreenshotHost>
    <ImportHost>
      <ShortcutImportRegistrar />
      <ExtensionImportHost>
      <McpCatalogSyncHost>
      <AutoImportHost>
      <main className="arc-navbar-shell">
        <MaintenanceBanner />
        <ArcTopBar />
        <TopNavbar />
        <div className="arc-app-outlet">
          <CardSectionsShell />
          <Outlet />
        </div>
        <LibraryWrapMigrationHost />
        <InterfaceTourHost />
      </main>
      </AutoImportHost>
      </McpCatalogSyncHost>
      </ExtensionImportHost>
    </ImportHost>
    </ScreenshotHost>
    </NotificationHost>
    <AppShortcutsHost />
    </ShortcutActionProvider>
    </ArcHistoryNavProvider>
    </GalleryMetaProvider>
    </GalleryFilterProvider>
    </AppUpdateProvider>
  );
}
