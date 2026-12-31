import { beforeEach, expect, it, vi } from 'vitest';
import type { McpDeps } from '../mcpDeps';
import { confirmMcpAction } from '../confirmMcpAction';

const mocks = vi.hoisted(() => ({ show: vi.fn(), enabled: vi.fn() }));
vi.mock('electron', () => ({ dialog: { showMessageBox: mocks.show } }));
vi.mock('../mcpToolAccess', () => ({ isMcpToolEnabled: mocks.enabled }));
vi.mock('../../appPreferences', () => ({}));
vi.mock('../../libraryRootConfig', () => ({}));

let root = 'A';
const deps: McpDeps = {
  isMcpEnabled: () => true, getLibraryRoot: () => root, assertWritable: () => undefined,
  getAppVersion: () => '1', getPlatform: () => 'win32'
};
const confirm = () => confirmMcpAction(deps, 'A', 'arc_empty_trash', 'Confirm', 'A');
beforeEach(() => {
  vi.resetAllMocks();
  root = 'A';
  mocks.enabled.mockReturnValue(true);
});

it('defaults to cancel and requires explicit approval', async () => {
  mocks.show.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
  await expect(confirm()).rejects.toThrow('cancelled');
  expect(mocks.show).toHaveBeenCalledWith(expect.objectContaining({ defaultId: 0, cancelId: 0 }));
  await expect(confirm()).resolves.toBeUndefined();
});

it('rejects approval if access or library changed while waiting', async () => {
  mocks.show.mockImplementationOnce(async () => { root = 'B'; return { response: 1 }; });
  await expect(confirm()).rejects.toThrow('access changed');
  root = 'A';
  mocks.show.mockImplementationOnce(async () => { mocks.enabled.mockReturnValue(false); return { response: 1 }; });
  await expect(confirm()).rejects.toThrow('access changed');
  await expect(confirm()).rejects.toThrow('access changed');
  expect(mocks.show).toHaveBeenCalledTimes(2);
});
