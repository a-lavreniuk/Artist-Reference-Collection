import { dialog } from 'electron';
import type { McpToolId } from '../shared/mcpToolCatalog';
import { assertMcpWriteAccess, type McpDeps } from './mcpDeps';
import { isMcpToolEnabled } from './mcpToolAccess';

let pending = false;

/** Require a local user decision; a tool argument cannot substitute for consent. */
export async function confirmMcpAction(
  deps: McpDeps, root: string, tool: McpToolId, message: string, detail: string
): Promise<void> {
  const checkAccess = () => {
    if (assertMcpWriteAccess(deps) !== root || !isMcpToolEnabled(tool)) {
      throw new Error('MCP access changed');
    }
  };
  checkAccess();
  if (pending) throw new Error('Another MCP confirmation is pending');
  pending = true;
  try {
    const signal = AbortSignal.timeout(45_000);
    const result = await dialog.showMessageBox({
      type: 'warning', title: 'ARC · Запрос MCP', message, detail,
      buttons: ['Отмена', 'Разрешить'], defaultId: 0, cancelId: 0, signal
    });
    if (signal.aborted || result.response !== 1) throw new Error('MCP operation cancelled');
    checkAccess();
  } finally {
    pending = false;
  }
}
