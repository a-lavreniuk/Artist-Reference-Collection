export type AutoImportSourceAction = 'ask' | 'keep' | 'trash';

export type AutoImportAssignment = {
  tagIds: string[];
  collectionIds: string[];
  sourceAction: AutoImportSourceAction;
};

export type AutoImportFolder = AutoImportAssignment & {
  id: string;
  path: string;
  name?: string;
  enabled: boolean;
};

export type AutoImportErrorKind = 'scan-folder' | 'scan-file' | 'watch' | 'import' | 'assignment' | 'sources' | 'space' | 'changed';

export type AutoImportErrorEntry = {
  id: number;
  folderId: string;
  folderPath: string;
  path: string;
  kind: AutoImportErrorKind;
  message: string;
  jobId: string | null;
  occurredAt: string | null;
  resolvedAt: string | null;
};

export type AutoImportErrorQuery = {
  libraryId: string;
  folderId?: string;
  beforeId?: number;
  activeOnly?: boolean;
};

export type AutoImportErrorPage = {
  entries: AutoImportErrorEntry[];
  nextBeforeId: number | null;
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
  sourceErrors: number;
  invalidAssignment: boolean;
  reviewDeferred: boolean;
  errorCount: number;
  activeErrorCount: number;
  scanErrors: number;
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
  errorCount: number;
  activeErrorCount: number;
  waitingForSpace: boolean;
  progress: { current: number; total: number } | null;
};

export type AutoImportCommand =
  | { type: 'enable'; enabled: boolean }
  | { type: 'save-folder'; folder: Omit<AutoImportFolder, 'id'> & { id?: string } }
  | { type: 'update-folder'; id: string; changes: Partial<Omit<AutoImportFolder, 'id'>> }
  | { type: 'set-folder-enabled'; id: string; enabled: boolean }
  | { type: 'remove-folder'; id: string }
  | { type: 'open-folder'; id: string }
  | { type: 'scan' | 'retry'; ids: string[] }
  | { type: 'retry-error'; errorId: number }
  | { type: 'resolve-assignments'; ids: string[]; useCurrentSettings: boolean }
  | { type: 'confirm'; folders: Array<{ id: string; token: string }> }
  | { type: 'defer-review'; ids: string[] }
  | { type: 'pause' | 'resume' | 'cancel' }
  | { type: 'sources'; folderId: string; path: string; token: string; action: 'keep' | 'trash' };

export type AutoImportAction = { libraryId: string } & AutoImportCommand;
