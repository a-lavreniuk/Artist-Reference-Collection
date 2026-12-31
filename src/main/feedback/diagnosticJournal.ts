import { atomicWriteJsonFile } from '../storage/atomicWrite';
import { promises as fs } from 'fs';
import path from 'path';

/** Only these fixed codes are ever persisted; no error messages, paths or user input. */
export const DIAGNOSTIC_CODES = ['app_started', 'app_ready', 'app_unhandled_exception', 'app_unhandled_rejection', 'startup_import_api_failed', 'startup_mcp_failed', 'startup_library_failed', 'update_check_failed', 'update_download_failed'] as const;
export type DiagnosticCode = typeof DIAGNOSTIC_CODES[number];
export type DiagnosticEvent = { code: DiagnosticCode; level: 'info' | 'warn' | 'error'; at: number };
export type DiagnosticJournal = { v: 1; events: DiagnosticEvent[] };
const MAX_BYTES = 16384;
const MAX_EVENTS = 200;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;

function validEvent(value: unknown, now: number): value is DiagnosticEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return Object.keys(event).length === 3 && DIAGNOSTIC_CODES.includes(event.code as DiagnosticCode)
    && ['info', 'warn', 'error'].includes(String(event.level)) && Number.isSafeInteger(event.at)
    && Number(event.at) >= now - MAX_AGE && Number(event.at) <= now;
}

export async function readDiagnosticJournal(directory: string, now = Date.now()): Promise<DiagnosticJournal> {
  try {
    const file = path.join(directory, 'support-diagnostics.json');
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return { v: 1, events: [] };
    const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || (parsed as DiagnosticJournal).v !== 1 || !Array.isArray((parsed as DiagnosticJournal).events)) return { v: 1, events: [] };
    return { v: 1, events: (parsed as DiagnosticJournal).events.filter((event) => validEvent(event, now)).slice(-MAX_EVENTS) };
  } catch {
    return { v: 1, events: [] };
  }
}

const queued = new Map<string, DiagnosticEvent[]>();
let writes = Promise.resolve();
/** Flush queued writes before taking the snapshot sent with the user's consent. */
export async function getDiagnosticSnapshot(directory: string): Promise<DiagnosticJournal> {
  await writes;
  return readDiagnosticJournal(directory);
}
export function recordDiagnosticEvent(directory: string, code: DiagnosticCode, level: DiagnosticEvent['level']): void {
  if (!DIAGNOSTIC_CODES.includes(code) || !['info', 'warn', 'error'].includes(level)) return;
  const batch = queued.get(directory) ?? [];
  batch.push({ code, level, at: Date.now() });
  if (batch.length > MAX_EVENTS) batch.shift();
  if (queued.has(directory)) return;
  queued.set(directory, batch);
  writes = writes.then(async () => {
    queued.delete(directory);
    const journal = await readDiagnosticJournal(directory);
    journal.events = [...journal.events, ...batch].slice(-MAX_EVENTS);
    await atomicWriteJsonFile(directory, path.join(directory, 'support-diagnostics.json'), journal, 0);
  }).catch(() => undefined);
}
