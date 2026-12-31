import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const userDataDir = path.join(os.tmpdir(), `arc-autostart-log-${process.pid}`);

vi.mock('electron', () => ({
  app: {
    getPath: () => userDataDir
  }
}));

import {
  autostartDebugLogPath,
  isAutostartDiagnosticsEnabled,
  logAutostartDecision
} from '../autostartDebugLog';

describe('autostartDebugLog', () => {
  beforeEach(() => {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    delete process.env.ARC_AUTOSTART_DEBUG;
  });

  afterEach(() => {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    delete process.env.ARC_AUTOSTART_DEBUG;
  });

  it('is disabled by default', () => {
    expect(isAutostartDiagnosticsEnabled(['electron', '.'])).toBe(false);
  });

  it('can be enabled with the cli flag', () => {
    expect(isAutostartDiagnosticsEnabled(['electron', '.', '--arc-autostart-debug'])).toBe(true);
  });

  it('can be enabled with the environment variable', () => {
    process.env.ARC_AUTOSTART_DEBUG = '1';
    expect(isAutostartDiagnosticsEnabled(['electron', '.'])).toBe(true);
  });

  it('writes nothing when disabled', () => {
    logAutostartDecision('startup', { startHiddenInTray: false }, false);
    expect(fs.existsSync(autostartDebugLogPath())).toBe(false);
  });

  it('appends a line with stage and payload when enabled', () => {
    logAutostartDecision('startup', { startHiddenInTray: true, argv: ['--private'], nested: { token: 'private' } }, true);
    const content = fs.readFileSync(autostartDebugLogPath(), 'utf8');
    expect(content).not.toContain('private');
    expect(content).toContain('stage=startup');
    expect(content).toContain('"startHiddenInTray":true');
  });
});
