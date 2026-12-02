import { app, BrowserWindow, Menu, nativeTheme } from 'electron';
import path from 'path';

import { configureAppProfile } from './appProfile';
import { recordDiagnosticEvent } from './feedback/diagnosticJournal';
import {
  bindDeepLinkSingleInstance,
  consumePendingDeepLink,
  registerArcProtocolClient
} from './deepLink';
import { isMcpStdioArgv } from './mcp/mcpStdioArgv';
import { runMcpStdioHost, silenceStdoutLogging } from './mcp/mcpStdioHost';

configureAppProfile();

function installMainProcessErrorHandlers(): void {
  process.on('uncaughtException', (err) => {
    recordDiagnosticEvent(app.getPath('userData'), 'app_unhandled_exception', 'error');
    console.error('[ARC] uncaughtException', err);
  });
  process.on('unhandledRejection', (reason) => {
    recordDiagnosticEvent(app.getPath('userData'), 'app_unhandled_rejection', 'error');
    console.error('[ARC] unhandledRejection', reason);
  });
}

installMainProcessErrorHandlers();
recordDiagnosticEvent(app.getPath('userData'), 'app_started', 'info');

const mcpStdioMode = isMcpStdioArgv();
if (mcpStdioMode) {
  silenceStdoutLogging();
} else {
  registerArcProtocolClient();
  if (!bindDeepLinkSingleInstance()) {
    process.exit(0);
  }
}

import { appIconPath } from './appIcon';
import { registerDevToolsShortcuts, toggleDevTools, unregisterDevToolsShortcuts } from './devTools';
import { registerArcIpc } from './ipc';
import { readLibraryRootSync, reconcileLibraryRootConfig } from './libraryRootConfig';
import { refreshBrandingIconIfNeeded } from './libraryFolderIcon';
import { refreshLibrarySessionSnapshotFromDisk } from './librarySessionSnapshot';
import { shutdownArcMediaServer, startArcMediaServer } from './media/mediaServerHost';
import { clearMediaStagingTokens } from './media/mediaStagingTokens';
import { startImportApiServer, stopImportApiServer } from './importApi/importApiHost';
import { startMcpServer, stopMcpServer } from './mcp/mcpHost';
import { registerMcpSetupIpc } from './mcp/mcpSetupClipboard';
import { createAppTray, destroyAppTray } from './tray';
import { consumeStartupAppMenuCommand, registerAppMenuIpc } from './appMenuCommands';
import { isSilentStartupAppMenuCommand, parseAppMenuCommandFromArgv } from './appMenuCommandParse';
import { bindFileDropGuards } from './fileDropGuards';
import { bindRendererShortcuts } from './rendererShortcuts';
import { applyStoredLaunchAtLogin, readAppPreferences, readAppPreferencesSync, registerAppPreferencesIpc, shouldStartHiddenInTray } from './appPreferences';
import { refreshAutoHiddenSignalHeartbeat, syncPendingHiddenAutostartMarker } from './launchAtLogin';
import {
  isAutostartDiagnosticsEnabled,
  logAutostartDecision
} from './autostartDebugLog';
import { registerAutoImportIpc, restartAutoImportWatcher } from './autoImportWatcher';
import { applyStoredScreenshotShortcut, unregisterScreenshotShortcuts } from './screenshotShortcut';
import { applyStoredFeedbackShortcut, registerFeedbackIpc, unregisterFeedbackShortcut } from './feedbackShortcut';
import { registerScreenshotIpc } from './screenshotCapture';
import { destroyScreenshotOverlay, registerScreenshotPickerIpc } from './screenshotOverlay';
import { destroyScreenshotWindowPicker, registerScreenshotWindowPickerIpc } from './screenshotWindowPicker';
import { destroyColorEyedropper, registerColorEyedropperIpc } from './colorEyedropperOverlay';
import { destroyCardViewerWindows, registerCardViewerIpc } from './cardViewerWindow';
import {
  bindMainWindow,
  getMainWindow,
  isMainWindowMaximized,
  registerWindowChromeIpc,
  setAppQuitting,
  showMainWindowFromUserAction
} from './windowChrome';
import { isScreenshotCaptureInFlight } from './screenshotSession';
import {
  needsOnboardingSetup,
  ONBOARDING_WINDOW_HEIGHT,
  ONBOARDING_WINDOW_WIDTH,
  registerOnboardingWindowModeIpc
} from './onboardingWindowMode';
import {
  destroyLoadingSplash,
  markMainWindowReadyToShow,
  prepareStartupWithoutSplash,
  registerLoadingSplashIpc,
  runLoadingSplashAtStartup,
  setLoadingSplashMilestone,
  setStartHiddenInTray,
  waitForLoadingBootstrapComplete
} from './loadingSplash';
import { initArcUpdater, registerArcUpdaterIpc } from './updater';
import { registerAiIpc, scheduleIdleIndexing, shutdownAiWorker } from './ipcAi';
import { shutdownLlamaBridge } from './ai/llamaCppBridge';
import { ensureLibraryReady } from './storage/libraryStorage';
import {
  clearSessionWindowSize,
  setSessionWindowSize,
  WINDOW_MIN_HEIGHT,
  WINDOW_MIN_WIDTH
} from './windowSize';

function createWindow(onboardingMode = false): BrowserWindow {
  const preloadPath = path.resolve(__dirname, '..', 'preload', 'index.js');
  const iconPath = appIconPath();

  const win = new BrowserWindow({
    width: onboardingMode ? ONBOARDING_WINDOW_WIDTH : WINDOW_MIN_WIDTH,
    height: onboardingMode ? ONBOARDING_WINDOW_HEIGHT : WINDOW_MIN_HEIGHT,
    minWidth: onboardingMode ? ONBOARDING_WINDOW_WIDTH : WINDOW_MIN_WIDTH,
    minHeight: onboardingMode ? ONBOARDING_WINDOW_HEIGHT : WINDOW_MIN_HEIGHT,
    maxWidth: onboardingMode ? ONBOARDING_WINDOW_WIDTH : undefined,
    maxHeight: onboardingMode ? ONBOARDING_WINDOW_HEIGHT : undefined,
    resizable: !onboardingMode,
    show: false,
    frame: false,
    backgroundColor: '#1a1a1e',
    ...(process.platform === 'win32' ? { roundedCorners: onboardingMode } : {}),
    icon: iconPath,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  win.setBackgroundColor('#1a1a1e');
  bindMainWindow(win);

  let resizeSaveTimer: ReturnType<typeof setTimeout> | null = null;

  win.on('resize', () => {
    if (win.isMaximized() || isMainWindowMaximized(win)) return;
    if (resizeSaveTimer) clearTimeout(resizeSaveTimer);
    resizeSaveTimer = setTimeout(() => {
      if (win.isDestroyed() || win.isMaximized() || isMainWindowMaximized(win)) return;
      const [width, height] = win.getSize();
      setSessionWindowSize(width, height);
    }, 300);
  });

  win.once('ready-to-show', () => {
    recordDiagnosticEvent(app.getPath('userData'), 'app_ready', 'info');
    markMainWindowReadyToShow(win, onboardingMode);
  });

  bindRendererShortcuts(win);

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    const openInspector =
      key === 'f12' || (input.control && input.shift && (key === 'i' || input.code === 'KeyI'));
    if (openInspector) {
      toggleDevTools();
      event.preventDefault();
    }
  });

  const dev = process.env.NODE_ENV === 'development';

  if (dev) {
    void win.loadURL('http://localhost:5173');
  } else {
    const indexHtml = path.join(__dirname, '..', 'renderer', 'dist', 'index.html');
    void win.loadFile(indexHtml);
  }

  return win;
}

if (!mcpStdioMode) {
  app.on('web-contents-created', (_event, contents) => {
    bindFileDropGuards(contents);
  });
}

app.whenReady().then(async () => {
  if (mcpStdioMode) {
    try {
      await runMcpStdioHost();
    } catch (err) {
      console.error('[ARC MCP stdio]', err instanceof Error ? err.message : err);
      app.exit(1);
    }
    return;
  }

  Menu.setApplicationMenu(null);
  nativeTheme.themeSource = 'system';

  try {
    await startImportApiServer();
  } catch (err) {
    console.error('[ARC Import API] failed to start:', err);
    recordDiagnosticEvent(app.getPath('userData'), 'startup_import_api_failed', 'error');
  }

  try {
    await startMcpServer();
  } catch (err) {
    console.error('[ARC MCP] failed to start:', err);
    recordDiagnosticEvent(app.getPath('userData'), 'startup_mcp_failed', 'error');
  }

  clearSessionWindowSize();
  registerLoadingSplashIpc();

  const prefsEarly = await readAppPreferences();
  const needsSetupEarly = needsOnboardingSetup(readLibraryRootSync(), prefsEarly.onboardingSetupCompleted);
  const startupMenuCommand = parseAppMenuCommandFromArgv(process.argv);
  const startHiddenInTray =
    shouldStartHiddenInTray(prefsEarly, needsSetupEarly) ||
    isSilentStartupAppMenuCommand(startupMenuCommand);
  await applyStoredLaunchAtLogin();

  logAutostartDecision('startup', {
    diagnosticsEnabled: isAutostartDiagnosticsEnabled(),
    platform: process.platform,
    argv: process.argv,
    prefs: {
      launchAtLogin: prefsEarly.launchAtLogin,
      launchAtLoginHidden: prefsEarly.launchAtLoginHidden,
      onboardingSetupCompleted: prefsEarly.onboardingSetupCompleted
    },
    loginItemSettings: app.getLoginItemSettings(),
    startHiddenInTray,
    startupMenuCommand
  });

  if (startHiddenInTray) {
    setStartHiddenInTray(true);
    await prepareStartupWithoutSplash();
    // Продлеваем запись причины, пока живёт тихо запущенный процесс: это отличает
    // автозапуск от ручного старта в той же сессии Windows.
    refreshAutoHiddenSignalHeartbeat();
    setInterval(refreshAutoHiddenSignalHeartbeat, 5 * 60 * 1000).unref?.();
  } else {
    await runLoadingSplashAtStartup();
  }

  if (!startHiddenInTray) {
    setLoadingSplashMilestone(0, 'Запуск приложения…');
  }

  setLoadingSplashMilestone(15, 'Инициализация модулей…');
  await reconcileLibraryRootConfig();
  let migrationStatus: { status: string } = { status: 'ok' };
  try {
    const { getMigrationStatus } = await import('./multiLibrary');
    migrationStatus = await getMigrationStatus();
  } catch (err) {
    console.error('[ARC] library migration check:', err);
  }
  // Self-named wrap locks the folder on Windows if SQLite stays open — wait until the user finishes the modal.
  const deferLibraryOpen = migrationStatus.status === 'needs_wrap_name';
  const libraryRootEarly = deferLibraryOpen ? null : readLibraryRootSync();
  if (libraryRootEarly) {
    try {
      await ensureLibraryReady(libraryRootEarly);
      setLoadingSplashMilestone(25, 'Подготовка базы данных…');
    } catch (err) {
      console.error('[ARC] ensureLibraryReady at startup:', err);
      recordDiagnosticEvent(app.getPath('userData'), 'startup_library_failed', 'error');
    }
  }
  await startArcMediaServer(libraryRootEarly);
  await refreshBrandingIconIfNeeded();
  registerArcIpc();
  registerAppPreferencesIpc();
  registerMcpSetupIpc();
  registerWindowChromeIpc();
  registerAppMenuIpc();
  registerScreenshotIpc();
  registerScreenshotPickerIpc();
  registerScreenshotWindowPickerIpc();
  registerColorEyedropperIpc();
  registerCardViewerIpc();
  registerOnboardingWindowModeIpc();
  registerFeedbackIpc();
  registerAutoImportIpc();
  void applyStoredScreenshotShortcut();
  applyStoredFeedbackShortcut();
  void readAppPreferences().then((loadedPrefs) => {
    restartAutoImportWatcher();
    if (loadedPrefs.aiSemanticSearchEnabled) scheduleIdleIndexing();
  });
  registerArcUpdaterIpc();
  registerAiIpc();
  registerDevToolsShortcuts();

  setLoadingSplashMilestone(35, 'Загрузка интерфейса…');
  const prefs = await readAppPreferences();
  const needsSetup = needsOnboardingSetup(readLibraryRootSync(), prefs.onboardingSetupCompleted);
  const mainWin = createWindow(needsSetup);
  mainWin.webContents.once('did-finish-load', () => {
    setLoadingSplashMilestone(55, 'Подготовка данных…');
  });
  void waitForLoadingBootstrapComplete();

  createAppTray();
  initArcUpdater();
  consumePendingDeepLink();
  consumeStartupAppMenuCommand();

  app.on('activate', () => {
    if (process.platform === 'darwin') {
      if (isScreenshotCaptureInFlight()) return;
      const win = getMainWindow();
      if (win && !win.isDestroyed() && !win.isVisible()) {
        showMainWindowFromUserAction();
        return;
      }
    }
    if (BrowserWindow.getAllWindows().length === 0) {
      void readAppPreferences().then((currentPrefs) => {
        createWindow(
          needsOnboardingSetup(readLibraryRootSync(), currentPrefs.onboardingSetupCompleted)
        );
      });
    }
  });
});

if (!mcpStdioMode) {
  app.on('before-quit', () => {
    setAppQuitting();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  let quitCleanupStarted = false;
  app.on('will-quit', (event) => {
    if (quitCleanupStarted) return;
    event.preventDefault();
    quitCleanupStarted = true;
    void (async () => {
      try {
        syncPendingHiddenAutostartMarker(readAppPreferencesSync());
        await refreshLibrarySessionSnapshotFromDisk();
        shutdownArcMediaServer();
        clearMediaStagingTokens();
        stopImportApiServer();
        await stopMcpServer();
        destroyAppTray();
        unregisterDevToolsShortcuts();
        unregisterScreenshotShortcuts();
        unregisterFeedbackShortcut();
        destroyScreenshotOverlay();
        destroyScreenshotWindowPicker();
        destroyColorEyedropper();
        destroyCardViewerWindows();
        destroyLoadingSplash();
        shutdownAiWorker();
        await Promise.race([
          shutdownLlamaBridge(),
          new Promise<void>((resolve) => {
            setTimeout(resolve, 4000);
          })
        ]);
        try {
          const { stopAutoImportWatcher } = await import('./autoImportWatcher');
          stopAutoImportWatcher();
        } catch {
          /* ignore */
        }
      } finally {
        app.quit();
      }
    })();
  });
}
