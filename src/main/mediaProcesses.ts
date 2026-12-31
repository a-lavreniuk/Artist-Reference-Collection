import type { ChildProcess } from 'node:child_process';

const active = new Set<ChildProcess>();
let stopping = false;

export function stopMediaProcess(child: ChildProcess): void {
  if (child.exitCode != null || child.signalCode != null) return;
  try { child.kill('SIGKILL'); } catch { /* already stopped */ }
}

export function trackMediaProcess(child: ChildProcess): void {
  if (stopping) {
    stopMediaProcess(child);
    return;
  }
  active.add(child);
  child.once('close', () => active.delete(child));
}

export function shutdownMediaProcesses(): void {
  stopping = true;
  for (const child of active) stopMediaProcess(child);
}
