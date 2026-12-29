import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useAppPreferences } from '../../../hooks/useAppPreferences';
import { isLibraryConfigured } from '../../../services/db';
import {
  getAiSettingsSnapshot,
  initAiSettingsSession,
  refreshAiSettings,
  subscribeAiSettings
} from '../settingsAiSession';

export function useSettingsAutoTag() {
  const { prefs, ready, update } = useAppPreferences();
  const [libraryReady, setLibraryReady] = useState(false);
  const aiSnapshot = useSyncExternalStore(subscribeAiSettings, getAiSettingsSnapshot, getAiSettingsSnapshot);

  useEffect(() => {
    void (async () => {
      setLibraryReady(await isLibraryConfigured());
    })();
    const onLibraryChanged = () => {
      void (async () => setLibraryReady(await isLibraryConfigured()))();
    };
    window.addEventListener('arc:library-changed', onLibraryChanged);
    return () => window.removeEventListener('arc:library-changed', onLibraryChanged);
  }, []);

  useEffect(() => {
    initAiSettingsSession();
    void refreshAiSettings();
  }, []);

  const captionInstalled = Boolean(
    aiSnapshot.status?.models.find((m) => m.role === 'caption' || m.modelId === 'joycaption-beta-one')
      ?.installed
  );
  const captionProductInstalled = prefs?.aiAutoTagModelInstalled === true;
  const heavyInstalled = captionProductInstalled;

  const baseDisabled = !ready || !libraryReady || !window.arc;
  const enableDisabled = baseDisabled;

  const enabled = prefs?.aiAutoTagEnabled === true;
  const volume = prefs?.aiAutoTagVolume ?? 50;
  const precision = prefs?.aiAutoTagPrecision ?? 50;
  const onImport = prefs?.aiAutoTagOnImport === true;
  const createNew = (prefs?.aiAutoTagCatalogMode ?? 'reuse') === 'reuse_create';

  const setEnabled = useCallback(
    async (next: boolean) => {
      if (enableDisabled) return;
      await update({ aiAutoTagEnabled: next });
    },
    [enableDisabled, update]
  );

  const markModelInstalled = useCallback(async () => {
    await update({ aiAutoTagModelInstalled: true });
  }, [update]);

  const setVolume = useCallback(
    async (next: number) => {
      if (baseDisabled) return;
      await update({ aiAutoTagVolume: next });
    },
    [baseDisabled, update]
  );
  const setPrecision = useCallback(
    async (next: number) => {
      if (baseDisabled) return;
      await update({ aiAutoTagPrecision: next });
    },
    [baseDisabled, update]
  );

  const setOnImport = useCallback(
    async (next: boolean) => {
      if (baseDisabled) return;
      await update({ aiAutoTagOnImport: next });
    },
    [baseDisabled, update]
  );

  const setCreateNew = useCallback(
    async (next: boolean) => {
      if (baseDisabled) return;
      await update({ aiAutoTagCatalogMode: next ? 'reuse_create' : 'reuse' });
    },
    [baseDisabled, update]
  );

  return {
    ready,
    libraryReady,
    heavyInstalled,
    captionFilesInstalled: captionInstalled,
    captionProductInstalled,
    baseDisabled,
    enableDisabled,
    enabled,
    volume,
    precision,
    onImport,
    createNew,
    setEnabled,
    markModelInstalled,
    setVolume,
    setPrecision,
    setOnImport,
    setCreateNew
  };
}
