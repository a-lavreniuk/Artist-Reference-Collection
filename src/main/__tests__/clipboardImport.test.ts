import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { deleteClipboardImportTemp, readClipboardOsFilePaths, writeClipboardImageTemp } from '../clipboardImport';

const read = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ clipboard: { read } }));

function item(type: string, value: Blob) {
  return { types: [type], getType: async (name: string) => {
    expect(name).toBe(type);
    return value;
  } };
}

it('reads file lists from asynchronous clipboard entries and ignores unrelated text', async () => {
  const uri = pathToFileURL(__filename).href;
  read.mockResolvedValueOnce([item('text/plain', new Blob(['ignored'])), item('text/uri-list', new Blob([uri]))]);
  expect(await readClipboardOsFilePaths()).toEqual([__filename]);
});

it.runIf(process.platform === 'win32')('accepts a Windows FileNameW clipboard item', async () => {
  const name = new Uint8Array(Buffer.from(__filename + '\0', 'utf16le'));
  read.mockResolvedValueOnce([item('electron application/osclipboard;format="FileNameW"', new Blob([name]))]);
  expect(await readClipboardOsFilePaths()).toEqual([__filename]);
});

it('saves pasted PNG data and cleans up the temporary file', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  read.mockResolvedValueOnce([item('image/png', new Blob([new Uint8Array(png)]))]);
  const result = await writeClipboardImageTemp();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  try {
    expect(await readFile(result.path)).toEqual(png);
  } finally {
    await deleteClipboardImportTemp(result.path);
  }
});

it('rejects invalid PNG and oversized clipboard payloads without allocating the latter', async () => {
  read.mockResolvedValueOnce([item('image/png', new Blob(['not a PNG']))]);
  expect(await writeClipboardImageTemp()).toEqual({ ok: false });
  const arrayBuffer = vi.fn();
  read.mockResolvedValueOnce([item('image/png', { size: 101 * 1024 * 1024, arrayBuffer } as unknown as Blob)]);
  expect(await writeClipboardImageTemp()).toEqual({ ok: false });
  expect(arrayBuffer).not.toHaveBeenCalled();
});

it('does not delete an unowned clipboard file', async () => {
  const { clipboardImportTempDir } = await import('../clipboardImportPaths');
  const path = await import('node:path');
  expect(await deleteClipboardImportTemp(path.join(clipboardImportTempDir(), 'arc-paste-other.png'))).toEqual({ ok: false });
});

it('ignores nonlocal file URLs and relative names', async () => {
  read.mockResolvedValueOnce([item('text/uri-list', new Blob(['file://server/path/sample.png']))]);
  expect(await readClipboardOsFilePaths()).toEqual([]);
});
