import { sanitizeLogText } from './privateLog';
import fs from 'fs';
import path from 'path';

import { app } from 'electron';

const LOG_FILE = 'autostart-debug.log';
const MAX_LOG_BYTES = 256 * 1024;

/** Диагностика включается только явно: флаг процесса или переменная окружения. */
export function isAutostartDiagnosticsEnabled(argv: readonly string[] = process.argv): boolean {
  if (process.env.ARC_AUTOSTART_DEBUG === '1') return true;
  return argv.includes('--arc-autostart-debug');
}

export function autostartDebugLogPath(): string {
  return path.join(app.getPath('userData'), LOG_FILE);
}

/**
 * Пишет одну строку диагностики автозапуска в файл userData.
 * Ничего не делает, если диагностика выключена; ошибки записи игнорируются.
 */
export function logAutostartDecision(
  stage: string,
  payload: Record<string, unknown>,
  enabled = isAutostartDiagnosticsEnabled()
): void {
  if (!enabled) return;
  try {
    const filePath = autostartDebugLogPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const safePayload = JSON.stringify(payload, (key, value) => {
      if (/token|secret|password|authorization|cookie|api[_-]?key|^argv$/i.test(key)) return '[redacted]';
      return typeof value === 'string' ? sanitizeLogText(value) : value;
    });
    const line = new Date().toISOString() + ' stage=' + sanitizeLogText(stage).replace(/[\r\n]/g, ' ') + ' ' + safePayload + '\n';
    const bytes = Buffer.byteLength(line);
    if (bytes > MAX_LOG_BYTES) return;
    let flag = 'wx';
    try {
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.nlink !== 1) return;
      if (stat.size + bytes > MAX_LOG_BYTES) fs.unlinkSync(filePath);
      else flag = 'a';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
    fs.appendFileSync(filePath, line, { flag });
  } catch {
    // Диагностика не должна ломать запуск.
  }
}
