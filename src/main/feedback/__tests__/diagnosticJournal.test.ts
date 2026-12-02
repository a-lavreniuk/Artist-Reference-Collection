import { describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { getDiagnosticSnapshot, readDiagnosticJournal, recordDiagnosticEvent } from '../diagnosticJournal';

describe('diagnostic journal', () => {
  it('flushes queued events and keeps the journal bounded', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-diagnostics-test-'));
    try {
      for (let i = 0; i < 205; i++) recordDiagnosticEvent(dir, 'update_check_failed', 'error');
      const snapshot = await getDiagnosticSnapshot(dir);
      expect(snapshot.events).toHaveLength(200);
      expect(snapshot.events.every((event) => event.code === 'update_check_failed')).toBe(true);
      expect((await fs.stat(path.join(dir, 'support-diagnostics.json'))).size).toBeLessThanOrEqual(16384);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  it('returns an empty journal for missing, corrupt and oversized files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-diagnostics-test-'));
    try {
      expect((await readDiagnosticJournal(dir)).events).toEqual([]);
      const file = path.join(dir, 'support-diagnostics.json');
      await fs.writeFile(file, '{broken');
      expect((await readDiagnosticJournal(dir)).events).toEqual([]);
      await fs.writeFile(file, 'x'.repeat(17000));
      expect((await readDiagnosticJournal(dir)).events).toEqual([]);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  it('discards secrets, unknown events and expired entries', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arc-diagnostics-test-'));
    try {
      const now = Date.now();
      await fs.writeFile(path.join(dir, 'support-diagnostics.json'), JSON.stringify({ v: 1, events: [
        { code: 'app_started', level: 'info', at: now },
        { code: 'app_started', level: 'info', at: now, token: 'secret' },
        { code: 'unknown', level: 'info', at: now },
        { code: 'app_started', level: 'info', at: now - 8 * 86400000 }
      ] }));
      expect((await readDiagnosticJournal(dir, now)).events).toEqual([{ code: 'app_started', level: 'info', at: now }]);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
