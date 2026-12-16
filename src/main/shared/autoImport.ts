export type AutoImportSourceAction = 'ask' | 'keep' | 'trash';

export type AutoImportAssignment = {
  tagIds: string[];
  collectionIds: string[];
  sourceAction: AutoImportSourceAction;
};

export type AutoImportFolder = AutoImportAssignment & {
  id: string;
  path: string;
  enabled: boolean;
};

export type AutoImportFolderStatus = AutoImportFolder & {
  available: boolean | null;
  pending: number;
  pendingBytes: number;
  pendingToken: string;
  pendingNames: string[];
  queued: number;
  imported: number;
  failed: number;
  blocked: number;
};

export type AutoImportSnapshot = {
  libraryId: string;
  enabled: boolean;
  paused: boolean;
  scanning: boolean;
  running: boolean;
  folders: AutoImportFolderStatus[];
  freeBytes: number | null;
  sourceRequests: Array<{ folderId: string; path: string; count: number; token: string }>;
  recentErrors: Array<{ path: string; message: string }>;
  waitingForSpace: boolean;
  reviewDeferred: boolean;
};

export type AutoImportCommand =
  | { type: 'enable'; enabled: boolean }
  | { type: 'save-folder'; folder: Omit<AutoImportFolder, 'id'> & { id?: string } }
  | {
      type: 'edit-folders';
      ids: string[];
      enabled?: boolean;
      sourceAction?: AutoImportSourceAction;
      addTags?: string[];
      removeTags?: string[];
    }
  | { type: 'remove-folder'; id: string }
  | { type: 'scan' | 'retry'; ids: string[] }
  | { type: 'resolve-assignments'; ids: string[]; useCurrentSettings: boolean }
  | { type: 'confirm'; folders: Array<{ id: string; token: string }> }
  | { type: 'defer-review' }
  | { type: 'pause' | 'resume' | 'cancel' }
  | { type: 'sources'; folderId: string; path: string; token: string; action: 'keep' | 'trash' };

export type AutoImportAction = { libraryId: string } & AutoImportCommand;
