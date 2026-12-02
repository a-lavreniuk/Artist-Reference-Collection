import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { app } from 'electron';

export const LAUNCH_AT_LOGIN_ARG = '--arc-launched-at-login';
export const LAUNCH_AT_LOGIN_HIDDEN_ARG = '--arc-launched-at-login-hidden';

const WINDOWS_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const PENDING_HIDDEN_AUTOSTART_FILE = 'pending-hidden-autostart';
const PENDING_HIDDEN_AUTOSTART_CONSUMED_BOOT_FILE = 'pending-hidden-autostart-consumed-boot';
const AUTO_HIDDEN_STATE_FILE = 'auto-hidden-state';

export function getLaunchAtLoginCliArgs(hidden: boolean): string[] {
  return hidden ? [LAUNCH_AT_LOGIN_HIDDEN_ARG] : [LAUNCH_AT_LOGIN_ARG];
}

export function allLaunchAtLoginCliArgSets(): string[][] {
  return [[], getLaunchAtLoginCliArgs(false), getLaunchAtLoginCliArgs(true)];
}

function argvIncludesFlag(argv: readonly string[], flag: string): boolean {
  return argv.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

export function wasLaunchedAtLoginFromArgv(argv: readonly string[]): boolean {
  return argvIncludesFlag(argv, LAUNCH_AT_LOGIN_ARG);
}

export function wasLaunchedHiddenAtLoginFromArgv(argv: readonly string[]): boolean {
  return argvIncludesFlag(argv, LAUNCH_AT_LOGIN_HIDDEN_ARG);
}

function windowsLoginItemRegistryNames(execPath: string): string[] {
  const names = new Set<string>([`electron.app.${app.getName()}`]);
  for (const item of app.getLoginItemSettings({ path: execPath }).launchItems ?? []) {
    if (item.name) names.add(item.name);
  }
  return [...names];
}

function buildWindowsRunValue(execPath: string, args: string[]): string {
  const quoted = execPath.includes(' ') ? `"${execPath}"` : execPath;
  if (args.length === 0) return quoted;
  return `${quoted} ${args.join(' ')}`;
}

export function buildWindowsRunValueForTest(execPath: string, args: string[]): string {
  return buildWindowsRunValue(execPath, args);
}

function execReg(args: string[]): void {
  execFileSync('reg', args, { stdio: 'ignore', windowsHide: true });
}

function deleteWindowsRunValue(regName: string): void {
  try {
    execReg(['delete', WINDOWS_RUN_KEY, '/v', regName, '/f']);
  } catch {
    // Missing key is fine.
  }
}

function writeWindowsRunValue(regName: string, value: string): void {
  execReg(['add', WINDOWS_RUN_KEY, '/v', regName, '/t', 'REG_SZ', '/d', value, '/f']);
}

function pendingHiddenAutostartPath(): string {
  return path.join(app.getPath('userData'), PENDING_HIDDEN_AUTOSTART_FILE);
}

function pendingHiddenAutostartConsumedBootPath(): string {
  return path.join(app.getPath('userData'), PENDING_HIDDEN_AUTOSTART_CONSUMED_BOOT_FILE);
}

function autoHiddenStatePath(): string {
  return path.join(app.getPath('userData'), AUTO_HIDDEN_STATE_FILE);
}

/** Stable id for the current Windows boot (second precision). */
export function approximateWindowsBootIdForTest(nowMs: number, uptimeSec: number): string {
  return String(Math.floor((nowMs - uptimeSec * 1000) / 1000));
}

function approximateWindowsBootId(): string {
  return approximateWindowsBootIdForTest(Date.now(), os.uptime());
}

export function markPendingHiddenAutostart(): void {
  if (process.platform !== 'win32') return;
  fs.writeFileSync(pendingHiddenAutostartPath(), String(Date.now()), 'utf8');
}

export function clearPendingHiddenAutostart(): void {
  if (process.platform !== 'win32') return;
  try {
    fs.unlinkSync(pendingHiddenAutostartPath());
  } catch {
    // Missing marker is fine.
  }
  try {
    fs.unlinkSync(pendingHiddenAutostartConsumedBootPath());
  } catch {
    // Missing consumed-boot marker is fine.
  }
}

/**
 * One-shot per boot: if the pending marker exists, treat this start as hidden
 * autostart. Keeps the pending marker for the next reboot; records the boot id
 * so a later manual launch in the same session does not hide again.
 */
export function consumePendingHiddenAutostart(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    fs.statSync(pendingHiddenAutostartPath());

    const bootId = approximateWindowsBootId();
    const consumedPath = pendingHiddenAutostartConsumedBootPath();
    try {
      if (fs.readFileSync(consumedPath, 'utf8').trim() === bootId) return false;
    } catch {
      // Not consumed for this boot yet.
    }

    fs.writeFileSync(consumedPath, bootId, 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function syncPendingHiddenAutostartMarker(prefs: {
  launchAtLogin: boolean;
  launchAtLoginHidden: boolean;
}): void {
  if (process.platform !== 'win32') return;
  if (prefs.launchAtLogin && prefs.launchAtLoginHidden) {
    markPendingHiddenAutostart();
  } else {
    clearPendingHiddenAutostart();
  }
}

function clearWindowsAutostartEntries(execPath: string): void {
  for (const args of allLaunchAtLoginCliArgSets()) {
    app.setLoginItemSettings({
      openAtLogin: false,
      path: execPath,
      args,
      enabled: false
    });
  }
  for (const regName of windowsLoginItemRegistryNames(execPath)) {
    deleteWindowsRunValue(regName);
  }
}

function applyWindowsLaunchAtLogin(open: boolean, hidden: boolean): void {
  const execPath = process.execPath;

  clearWindowsAutostartEntries(execPath);

  if (!open) {
    clearPendingHiddenAutostart();
    return;
  }

  const args = getLaunchAtLoginCliArgs(hidden);

  // Task Manager / StartupApproved integration.
  app.setLoginItemSettings({
    openAtLogin: true,
    path: execPath,
    args,
    enabled: true
  });

  const regValue = buildWindowsRunValue(execPath, args);
  for (const regName of windowsLoginItemRegistryNames(execPath)) {
    // Electron writes the Run key without args — restore the command line last.
    writeWindowsRunValue(regName, regValue);
  }

  // Keep the marker armed while hidden autostart is on so the next boot still
  // has a fallback after argv loss or a force-killed session (no will-quit).
  if (hidden) {
    markPendingHiddenAutostart();
  } else {
    clearPendingHiddenAutostart();
  }
}

export function applyLaunchAtLogin(open: boolean, hidden = false): void {
  if (process.platform === 'linux') return;

  if (process.platform === 'win32') {
    applyWindowsLaunchAtLogin(open, hidden);
    return;
  }

  app.setLoginItemSettings({
    openAtLogin: open,
    openAsHidden: open && hidden
  });
}

/**
 * Prefs already require launchAtLoginHidden. Decide whether *this* process
 * start is a login autostart (vs a manual launch).
 */
export function resolveWindowsHiddenAutostart(input: {
  argv: readonly string[];
  wasOpenedAtLogin: boolean;
  pendingMarkerActive: boolean;
}): boolean {
  if (detectWindowsHiddenAutostartSignal(input) !== null) return true;
  return input.pendingMarkerActive;
}

export type WindowsHiddenAutostartSignal =
  | 'hidden-argv'
  | 'login-argv'
  | 'was-opened-at-login';

/** Явные признаки автозапуска без обращения к файловой системе. */
export function detectWindowsHiddenAutostartSignal(input: {
  argv: readonly string[];
  wasOpenedAtLogin: boolean;
}): WindowsHiddenAutostartSignal | null {
  if (wasLaunchedHiddenAtLoginFromArgv(input.argv)) return 'hidden-argv';
  // Registry / updater иногда сохраняют только «видимый» флаг автозапуска.
  if (wasLaunchedAtLoginFromArgv(input.argv)) return 'login-argv';
  if (input.wasOpenedAtLogin) return 'was-opened-at-login';
  return null;
}

export function markHiddenAutostartConsumedForCurrentBoot(): void {
  if (process.platform !== 'win32') return;
  try {
    fs.writeFileSync(pendingHiddenAutostartConsumedBootPath(), approximateWindowsBootId(), 'utf8');
  } catch {
    // Best-effort; missing userData is unlikely after app ready.
  }
}

/** Была ли уже зафиксирована причина скрытого старта на текущей загрузке Windows. */
export function wasAutoHiddenSignalRecordedForCurrentBoot(): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const raw = JSON.parse(fs.readFileSync(autoHiddenStatePath(), 'utf8')) as { bootId?: unknown };
    return raw.bootId === approximateWindowsBootId();
  } catch {
    return false;
  }
}

/**
 * Записывает причину, по которой старт признан тихим автозапуском.
 * Нужна, чтобы отличить автозапуск от ручного запуска в той же сессии Windows.
 */
export function recordAutoHiddenSignal(reason: string): void {
  if (process.platform !== 'win32') return;
  try {
    fs.writeFileSync(
      autoHiddenStatePath(),
      JSON.stringify({ bootId: approximateWindowsBootId(), at: Date.now(), reason }),
      'utf8'
    );
  } catch {
    // Best-effort; missing userData is unlikely after app ready.
  }
}

/** Продлевает запись причины, пока приложение работает. */
export function refreshAutoHiddenSignalHeartbeat(): void {
  if (process.platform !== 'win32') return;
  try {
    const raw = JSON.parse(fs.readFileSync(autoHiddenStatePath(), 'utf8')) as Record<string, unknown>;
    if (raw.bootId !== approximateWindowsBootId()) return;
    raw.at = Date.now();
    fs.writeFileSync(autoHiddenStatePath(), JSON.stringify(raw), 'utf8');
  } catch {
    // Нет записи — нечего продлевать.
  }
}

function wasLaunchedHiddenAtLoginOnWindows(
  argv: readonly string[],
  loginItemSettings: Electron.LoginItemSettings
): boolean {
  const signal = detectWindowsHiddenAutostartSignal({
    argv,
    wasOpenedAtLogin: loginItemSettings.wasOpenedAtLogin === true
  });
  if (signal) {
    markHiddenAutostartConsumedForCurrentBoot();
    recordAutoHiddenSignal(signal);
    return true;
  }

  if (consumePendingHiddenAutostart()) {
    recordAutoHiddenSignal('pending-marker');
    return true;
  }

  return false;
}

export function shouldStartHiddenInTrayFromLaunch(
  launchAtLogin: boolean,
  launchAtLoginHidden: boolean,
  needsOnboarding: boolean,
  argv: readonly string[],
  loginItemSettings: Electron.LoginItemSettings
): boolean {
  if (process.platform === 'linux' || needsOnboarding) return false;
  if (!launchAtLogin || !launchAtLoginHidden) return false;

  if (process.platform === 'win32') {
    return wasLaunchedHiddenAtLoginOnWindows(argv, loginItemSettings);
  }

  if (!loginItemSettings.wasOpenedAtLogin) return false;
  if (process.platform === 'darwin') return loginItemSettings.wasOpenedAsHidden === true;
  return false;
}
