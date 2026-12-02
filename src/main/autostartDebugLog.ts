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
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > MAX_LOG_BYTES) fs.unlinkSync(filePath);
    } catch {
      // Файла ещё нет.
    }
    fs.appendFileSync(
      filePath,
      `${new Date().toISOString()} stage=${stage} ${JSON.stringify(payload)}\n`,
      'utf8'
    );
  } catch {
    // Диагностика не должна ломать запуск.
  }
}
