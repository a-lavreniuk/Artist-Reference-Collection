/** FileList and DataTransfer lose their native accessors when crossing contextBridge. */
export function extractDroppedFilePaths(dt: DataTransfer): string[] {
  if (!dt.files?.length) return [];
  return window.arc?.getPathsForDroppedFiles?.(Array.from(dt.files)) ?? [];
}
