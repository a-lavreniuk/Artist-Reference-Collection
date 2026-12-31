import { arcIpc } from '../arcIpc';
import path from 'path';

import { clipboard, type BrowserWindow } from 'electron';

import { readAppPreferencesSync, writeAppPreferences } from '../appPreferences';
import { localApiAuthHeaders } from '../localApiAuth';
import { ARC_MCP_PORT, ARC_MCP_URL } from './constants';

export function registerCredentialIpc(getWindow: () => BrowserWindow | null | undefined): void {
  arcIpc.handle('arc:credential-action', async (event, target: unknown, action: unknown) => {
    const win = getWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame) return false;
    if (target !== 'extension' && target !== 'mcp') return false;
    if (action === 'rotate') {
      await writeAppPreferences(target === 'extension' ? { localApiSecret: '' } : { mcpApiSecret: '' });
      return true;
    }
    if (action !== 'copy') return false;
    const prefs = readAppPreferencesSync();
    const secret = target === 'extension' ? prefs.localApiSecret : prefs.mcpApiSecret;
    if (!secret) return false;
    await clipboard.writeText(target === 'extension' ? secret : buildMcpSetupPackageText({ secret }));
    return true;
  });
}

export type McpStdioLaunch = {
  command: string;
  args: string[];
};

/** Absolute command + args for stdio MCP clients. */
export function getMcpStdioLaunch(): McpStdioLaunch {
  if (process.defaultApp) {
    const appEntry = path.resolve(process.argv[1] ?? path.join(__dirname, '..', '..'));
    return { command: process.execPath, args: [appEntry, '--mcp'] };
  }
  return { command: process.execPath, args: ['--mcp'] };
}

export function buildHttpMcpServerConfig(secret?: string): Record<string, unknown> {
  const token = (secret ?? readAppPreferencesSync().mcpApiSecret ?? '').trim();
  const config: Record<string, unknown> = {
    url: ARC_MCP_URL
  };
  if (token) {
    // Cursor HTTP MCP: Authorization Bearer is the documented header form.
    // ARC also accepts x-arc-local-token (see localApiAuth).
    config.headers = localApiAuthHeaders(token);
  }
  return config;
}

export function buildStdioMcpServerConfig(launch: McpStdioLaunch = getMcpStdioLaunch()): Record<string, unknown> {
  return {
    command: launch.command,
    args: launch.args
  };
}

/**
 * Neutral structured package for the clipboard (no product/agent brand names).
 * Contains both HTTP and stdio options so the MCP client can pick one.
 */
export function buildMcpSetupPackageText(options?: {
  launch?: McpStdioLaunch;
  port?: number;
  secret?: string;
}): string {
  const launch = options?.launch ?? getMcpStdioLaunch();
  const port = options?.port ?? ARC_MCP_PORT;
  const secret = options?.secret ?? readAppPreferencesSync().mcpApiSecret ?? '';
  const httpJson = JSON.stringify(
    {
      mcpServers: {
        'arc-mcp': buildHttpMcpServerConfig(secret)
      }
    },
    null,
    2
  );
  const stdioJson = JSON.stringify(
    {
      mcpServers: {
        'arc-mcp': buildStdioMcpServerConfig(launch)
      }
    },
    null,
    2
  );

  return [
    '# Подключение ARC по MCP',
    '',
    'ARC должен быть запущен, переключатель MCP в настройках — включён.',
    '',
    'Ниже два варианта конфигурации. Если клиент умеет подключаться по URL — используйте HTTP.',
    'Иначе используйте stdio (локальный процесс).',
    '',
    'HTTP-запросы должны передавать Authorization: Bearer <секрет MCP из настроек ARC>.',
    '',
    `## HTTP (порт ${port})`,
    '',
    '```json',
    httpJson,
    '```',
    '',
    '## stdio (локальный процесс)',
    '',
    '```json',
    stdioJson,
    '```',
    ''
  ].join('\n');
}
