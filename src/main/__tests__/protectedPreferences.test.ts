import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  dir: '',
  available: true,
  handlers: new Map<string, (...args: unknown[]) => Promise<any>>(),
  restart: vi.fn(),
  copy: vi.fn()
}));
vi.mock('../arcIpc', async () => ({ arcIpc: (await import('electron')).ipcMain }));
vi.mock('electron', () => ({
  app: { getPath: () => state.dir },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => state.available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (value: string) => Buffer.from(value),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString(), shouldReEncrypt: false })
  },
  ipcMain: { handle: (name: string, handler: never) => state.handlers.set(name, handler) },
  clipboard: { writeText: state.copy }
}));
vi.mock('../launchAtLogin', () => ({ applyLaunchAtLogin: vi.fn() }));
vi.mock('../screenshotShortcut', () => ({ registerScreenshotShortcut: vi.fn() }));
vi.mock('../importApi/importApiHost', () => ({ restartImportApiServer: state.restart }));
vi.mock('../mcp/mcpHost', () => ({ restartMcpServer: state.restart }));

const file = () => path.join(state.dir, 'arc-app-preferences.json');
const disk = () => JSON.parse(fs.readFileSync(file(), 'utf8'));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  state.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-pref-test-'));
  state.available = true;
  state.handlers.clear();
});
afterEach(() => fs.rmSync(state.dir, { recursive: true, force: true }));

describe('protected preferences', () => {
  it('migrates both credentials once and preserves them across a restart', async () => {
    const prefs = await import('../appPreferences');
    const original = prefs.defaultAppPreferences();
    fs.writeFileSync(file(), JSON.stringify(original));
    expect(await prefs.readAppPreferences()).toMatchObject({
      localApiSecret: original.localApiSecret, mcpApiSecret: original.mcpApiSecret
    });
    expect(disk()).not.toHaveProperty('localApiSecret');
    expect(disk()).not.toHaveProperty('mcpApiSecret');
    expect(disk().encryptedTokens).toBeTruthy();
    vi.resetModules();
    expect((await (await import('../appPreferences')).readAppPreferences())).toMatchObject({
      localApiSecret: original.localApiSecret, mcpApiSecret: original.mcpApiSecret
    });
  });

  it('keeps secrets out of generic IPC in both directions', async () => {
    const prefs = await import('../appPreferences');
    prefs.registerAppPreferencesIpc();
    const before = await prefs.readAppPreferences();
    for (const name of ['arc:app-preferences-get', 'arc:app-preferences-set']) {
      const result = await state.handlers.get(name)!({}, { localApiSecret: '', mcpApiSecret: '' });
      expect(result).not.toHaveProperty('localApiSecret');
      expect(result).not.toHaveProperty('mcpApiSecret');
    }
    expect(prefs.readAppPreferencesSync()).toEqual(before);
    expect(state.restart).not.toHaveBeenCalled();
  });

  it('limits clipboard and rotation to the main frame and rotates only one token', async () => {
    const prefs = await import('../appPreferences');
    const before = await prefs.readAppPreferences();
    const sender = { mainFrame: {} };
    const win = { isDestroyed: () => false, webContents: sender };
    const { registerCredentialIpc } = await import('../mcp/mcpSetupClipboard');
    registerCredentialIpc(() => win as unknown as Electron.BrowserWindow);
    const invoke = state.handlers.get('arc:credential-action')!;
    const event = { sender, senderFrame: sender.mainFrame };
    expect(await invoke({ sender, senderFrame: {} }, 'extension', 'copy')).toBe(false);
    expect(state.copy).not.toHaveBeenCalled();
    expect(await invoke(event, 'extension', 'copy')).toBe(true);
    expect(state.copy).toHaveBeenCalledWith(before.localApiSecret);
    expect(await invoke(event, 'mcp', 'rotate')).toBe(true);
    expect(prefs.readAppPreferencesSync().mcpApiSecret).not.toBe(before.mcpApiSecret);
    expect(prefs.readAppPreferencesSync().localApiSecret).toBe(before.localApiSecret);
    expect(state.restart).toHaveBeenCalledOnce();
  });

  it('retains the encrypted payload when the vault is locked', async () => {
    const original = (await (await import('../appPreferences')).readAppPreferences());
    const sealed = disk().encryptedTokens;
    vi.resetModules();
    state.available = false;
    const prefs = await import('../appPreferences');
    expect((await prefs.readAppPreferences()).mcpApiSecret).toBe('');
    await prefs.writeAppPreferences({ closeToTrayOnWindowClose: true });
    await expect(prefs.writeAppPreferences({ localApiSecret: '' })).rejects.toThrow();
    expect(disk().encryptedTokens).toBe(sealed);
    vi.resetModules();
    state.available = true;
    expect((await (await import('../appPreferences')).readAppPreferences()).mcpApiSecret).toBe(original.mcpApiSecret);
  });

  it('merges concurrent writes and does not advance cache after a failed write', async () => {
    const prefs = await import('../appPreferences');
    await Promise.all([prefs.writeAppPreferences({ closeToTrayOnWindowClose: true }),
      prefs.writeAppPreferences({ onboardingSetupCompleted: true })]);
    expect(disk()).toMatchObject({ closeToTrayOnWindowClose: true, onboardingSetupCompleted: true });
    fs.renameSync(state.dir, state.dir + '-moved');
    fs.writeFileSync(state.dir, 'blocked');
    try {
      await expect(prefs.writeAppPreferences({ closeToTrayOnWindowClose: false })).rejects.toThrow();
      expect(prefs.readAppPreferencesSync().closeToTrayOnWindowClose).toBe(true);
    } finally {
      fs.unlinkSync(state.dir);
      fs.renameSync(state.dir + '-moved', state.dir);
    }
  });

  it('restores a damaged preferences file from a protected backup without losing credentials', async () => {
    const prefs = await import('../appPreferences');
    const before = await prefs.writeAppPreferences({ closeToTrayOnWindowClose: false });
    expect(fs.readFileSync(file() + '.bak', 'utf8')).not.toContain(before.localApiSecret);
    fs.writeFileSync(file(), '{');
    vi.resetModules();
    const restored = await import('../appPreferences');
    expect(await restored.readAppPreferences()).toMatchObject({
      closeToTrayOnWindowClose: false, localApiSecret: before.localApiSecret, mcpApiSecret: before.mcpApiSecret
    });
    expect(restored.getPreferenceWarning()).toBeTruthy();
    expect(disk().encryptedTokens).toBeTruthy();
    expect(fs.readdirSync(state.dir).some(name => name.includes('.corrupt-'))).toBe(true);
  });

  it('leaves legacy tokens in place when encryption is unavailable, then retries on restart', async () => {
    const prefs = await import('../appPreferences');
    const before = prefs.defaultAppPreferences();
    fs.writeFileSync(file(), JSON.stringify(before));
    state.available = false;
    expect((await prefs.readAppPreferences()).localApiSecret).toBe(before.localApiSecret);
    await expect(prefs.writeAppPreferences({ mcpApiSecret: '' })).rejects.toThrow();
    expect(disk()).toEqual(before);
    vi.resetModules();
    state.available = true;
    expect((await (await import('../appPreferences')).readAppPreferences()).mcpApiSecret).toBe(before.mcpApiSecret);
    expect(disk()).not.toHaveProperty('mcpApiSecret');
  });

  it('does not replace a corrupt primary until the backup is decrypted', async () => {
    const prefs = await import('../appPreferences');
    await prefs.readAppPreferences();
    const backup = fs.readFileSync(file() + '.bak', 'utf8');
    fs.writeFileSync(file(), '{');
    vi.resetModules();
    state.available = false;
    const locked = await import('../appPreferences');
    expect((await locked.readAppPreferences()).localApiSecret).toBe('');
    await expect(locked.writeAppPreferences({ closeToTrayOnWindowClose: false })).rejects.toThrow();
    expect(fs.readFileSync(file(), 'utf8')).toBe('{');
    expect(fs.readFileSync(file() + '.bak', 'utf8')).toBe(backup);
  });

  it('initializes once and replaces a legacy backup without changing the current credentials', async () => {
    const prefs = await import('../appPreferences');
    const [a, b] = await Promise.all([prefs.readAppPreferences(), prefs.readAppPreferences()]);
    expect(a).toBe(b);
    fs.writeFileSync(file() + '.bak', JSON.stringify(prefs.defaultAppPreferences()));
    vi.resetModules();
    const reloaded = await import('../appPreferences');
    expect(reloaded.readAppPreferencesSync().mcpApiSecret).toBe('');
    expect((await reloaded.readAppPreferences()).mcpApiSecret).toBe(a.mcpApiSecret);
    const backup = JSON.parse(fs.readFileSync(file() + '.bak', 'utf8'));
    expect(backup).not.toHaveProperty('localApiSecret');
    expect(backup.encryptedTokens).toBe(disk().encryptedTokens);
  });

  it('preserves oversized settings without parsing or replacing them', async () => {
    fs.writeFileSync(file(), '{}');
    fs.truncateSync(file(), 9 * 1024 * 1024);
    const prefs = await import('../appPreferences');
    await expect(prefs.writeAppPreferences({ closeToTrayOnWindowClose: true })).rejects.toThrow();
    expect(fs.statSync(file()).size).toBe(9 * 1024 * 1024);
  });

  it('preserves unreadable files', async () => {
    fs.writeFileSync(file(), '{');
    const prefs = await import('../appPreferences');
    await expect(prefs.writeAppPreferences({ closeToTrayOnWindowClose: true })).rejects.toThrow();
    expect(fs.readFileSync(file(), 'utf8')).toBe('{');
  });
});
