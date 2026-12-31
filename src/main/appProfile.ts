import { mkdirSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { app } from 'electron';
import path from 'path';

let devProfile = false;

/** Разделяет dev и установленную версию: userData, библиотека по умолчанию. Вызывать до app.whenReady(). */
export function configureAppProfile(): void {
  devProfile = !app.isPackaged;
  app.setName('ARC');
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.arc.artist-reference-collection');
  }
  // Isolated smoke runs must not touch the installed profile or the user's library.
  if (app.commandLine.hasSwitch('arc-temporary-profile')) {
    const root = mkdtempSync(path.join(tmpdir(), 'arc-profile-'));
    for (const key of ['userData', 'sessionData', 'documents', 'logs'] as const) {
      const dir = path.join(root, key);
      mkdirSync(dir);
      app.setPath(key, dir);
    }
    return;
  }
  if (!devProfile) {
    app.setPath('userData', path.join(app.getPath('appData'), 'ARC'));
    return;
  }

  const defaultUserData = app.getPath('userData');
  app.setPath('userData', `${defaultUserData}-dev`);
}

export function isDevProfile(): boolean {
  return devProfile;
}

export function getDefaultLibraryFolderName(): string {
  return isDevProfile() ? 'Библиотека ARC (Dev)' : 'Библиотека ARC';
}
