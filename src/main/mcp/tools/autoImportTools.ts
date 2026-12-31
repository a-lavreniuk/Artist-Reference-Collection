import { confirmMcpAction } from '../confirmMcpAction';
import { z } from 'zod';
import { applyAutoImportCommandForRoot, getAutoImportSnapshot } from '../../autoImportWatcher';
import { runMcpRead, runMcpWrite } from '../mcpToolRuntime';
import type { McpRegisterContext } from './registerContext';

const folderId = z.string().trim().min(1).describe('ID папки из arc_list_auto_import_folders');
const folderPath = z.string().trim().min(1).describe('Абсолютный путь к папке на диске');
const sourceAction = z.enum(['ask', 'keep', 'trash']).describe('Действие с исходниками после успешного импорта');
const tagIds = z.array(z.string().trim().min(1)).describe('ID меток, назначаемых будущим карточкам');
const collectionIds = z.array(z.string().trim().min(1)).describe('ID коллекций, назначаемых будущим карточкам');

export function registerAutoImportTools(ctx: McpRegisterContext): void {
  const { server, deps, registerIfEnabled, desc } = ctx;

  registerIfEnabled('arc_list_auto_import_folders', () => {
    server.registerTool('arc_list_auto_import_folders', {
      description: desc('arc_list_auto_import_folders'), inputSchema: {}
    }, async () => runMcpRead(deps, async (root) => {
      const snapshot = await getAutoImportSnapshot(root);
      if (!snapshot) throw new Error('Автоимпорт сейчас недоступен');
      return {
        libraryId: snapshot.libraryId,
        enabled: snapshot.enabled,
        folders: snapshot.folders.map(({ pendingToken: _token, pendingNames: _names, ...folder }) => folder)
      };
    }));
  });

  registerIfEnabled('arc_create_auto_import_folder', () => {
    server.registerTool('arc_create_auto_import_folder', {
      description: desc('arc_create_auto_import_folder'),
      inputSchema: {
        path: folderPath,
        name: z.string().trim().min(1).optional(),
        enabled: z.boolean().optional(),
        tagIds: tagIds.optional(),
        collectionIds: collectionIds.optional(),
        sourceAction: sourceAction.optional()
      }
    }, async (input) => runMcpWrite(deps, async (root) => {
      if (input.sourceAction === 'trash') {
        await confirmMcpAction(deps, root, 'arc_create_auto_import_folder',
          'Перемещать исходники в корзину после автоимпорта?', input.path);
      }
      const folder = await applyAutoImportCommandForRoot(root, {
        type: 'save-folder',
        folder: {
          ...input,
          enabled: input.enabled ?? true,
          tagIds: input.tagIds ?? [],
          collectionIds: input.collectionIds ?? [],
          sourceAction: input.sourceAction ?? 'ask'
        }
      });
      return { folder };
    }));
  });

  registerIfEnabled('arc_update_auto_import_folder', () => {
    server.registerTool('arc_update_auto_import_folder', {
      description: desc('arc_update_auto_import_folder'),
      inputSchema: {
        folderId,
        path: folderPath.optional(),
        name: z.string().trim().min(1).optional(),
        enabled: z.boolean().optional(),
        tagIds: tagIds.optional(),
        collectionIds: collectionIds.optional(),
        sourceAction: sourceAction.optional()
      }
    }, async ({ folderId: id, ...changes }) => runMcpWrite(deps, async (root) => {
      if (!Object.values(changes).some((value) => value !== undefined)) {
        throw new Error('Укажите хотя бы одну настройку для изменения');
      }
      const current = (await getAutoImportSnapshot(root))?.folders.find(folder => folder.id === id);
      if ((changes.sourceAction ?? current?.sourceAction) === 'trash') {
        await confirmMcpAction(deps, root, 'arc_update_auto_import_folder',
          'Разрешить MCP изменить автоимпорт с перемещением исходников в корзину?',
          changes.path ?? current?.path ?? id);
      }
      const folder = await applyAutoImportCommandForRoot(root, { type: 'update-folder', id, changes });
      return { folder };
    }));
  });

  registerIfEnabled('arc_delete_auto_import_folder', () => {
    server.registerTool('arc_delete_auto_import_folder', {
      description: desc('arc_delete_auto_import_folder'), inputSchema: { folderId }
    }, async ({ folderId: id }) => runMcpWrite(deps, async (root) => {
      await applyAutoImportCommandForRoot(root, { type: 'remove-folder', id });
      return { folderId: id, deleted: true };
    }));
  });
}
