import { beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'node:path';

const m = vi.hoisted(() => ({ caption: vi.fn(), wd: vi.fn(), cached: vi.fn(), activeRoot: vi.fn(), db: vi.fn(), embed: vi.fn(), cleanup: vi.fn(), prefs: vi.fn(), qwen: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => 'profile' }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../appPreferences', () => ({ readAppPreferences: m.prefs }));
vi.mock('../../libraryRootConfig', () => ({ readLibraryRootFromDisk: async () => 'library' }));
vi.mock('../../storage/libraryStorage', () => ({ ensureLibraryReady: async () => {}, listAllTags: () => [{ id: 'a', name: 'portrait', description: 'портрет' }, { id: 'b', name: 'long hair' }, { id: 'c', name: 'specific scene', description: 'two women' }] }));
vi.mock('../../storage/cardEmbeddings', () => ({ cosineSimilarity: () => 0 }));
vi.mock('../../storage/db', () => ({ getActiveLibraryRoot: m.activeRoot, getLibraryDb: m.db }));
vi.mock('../../mcp/tagCatalogService', () => ({}));
vi.mock('../modelManager', () => ({ isModelInstalled: async () => true }));
vi.mock('../qwenTags', () => ({ resolveQwenTags: m.qwen }));
vi.mock('../llamaCppBridge', () => ({ captionImageViaServer: m.caption }));
vi.mock('../wdTagger', () => ({ predictWdTags: m.wd, WD_MODEL_REVISION: 'test-model' }));
vi.mock('../wdPredictionCache', () => ({ predictWdTagsCached: m.cached }));
vi.mock('../aiWorkerBridge', () => ({ embedTagInWorker: m.embed }));
vi.mock('../visionFrames', () => ({ resolveVisionFrames: async () => ({ framePaths: ['image'], cleanup: m.cleanup }) }));
vi.mock('../../ipcNavigationPriority', () => ({ waitForNavigationIpc: async () => {} }));
import { suggestTagsForCard } from '../suggestTags';

const response = JSON.stringify({ subjects: ['portrait'], setting: [], lighting: [], composition: [], palette: [], style: [], materials: [], mood: [] });
// Structured model output requires Cyrillic; the exact alias maps it to the catalog.
const responseRu = JSON.stringify({ subjects: ['портрет'], setting: [], lighting: [], composition: [], palette: [], style: [], materials: [], mood: [] });

describe('independent auto-tag sources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.prefs.mockResolvedValue({ aiAutoTagEnabled: true, aiAutoTagModelInstalled: true, aiAutoTagWd: true, aiAutoTagQwen: true, aiAutoTagVolume: 50, aiAutoTagPrecision: 100, aiAutoTagCatalogMode: 'reuse' });
    m.qwen.mockReturnValue({ weights: 'model', projector: 'projector' });
    m.caption.mockResolvedValue(responseRu);
    m.wd.mockResolvedValue([{ name: 'long hair', score: 0.8 }]);
    m.cached.mockResolvedValue([{ name: 'long hair', score: 0.8 }]);
    m.activeRoot.mockReturnValue(null);
    m.db.mockReturnValue(null);
    m.cleanup.mockResolvedValue(undefined);
  });
  it('keeps WD results when the primary model fails', async () => {
    m.caption.mockRejectedValue(new Error('primary failed'));
    const result = await suggestTagsForCard('a', { allowCreate: false });
    expect(result.ok).toBe(true);
    if (result.ok) { expect(result.tagIds).toEqual(['b']); expect(result.sources.primary).toBe('error'); expect(result.warnings).toHaveLength(1); }
    expect(m.cleanup).toHaveBeenCalledOnce();
  });
  it('keeps primary suggestions when WD fails', async () => {
    m.wd.mockRejectedValue(new Error('WD failed'));
    const result = await suggestTagsForCard('a', { allowCreate: false });
    expect(result.ok).toBe(true);
    if (result.ok) { expect(result.candidates).toEqual(['портрет']); expect(result.sources.wd).toBe('error'); expect(result.warnings).toHaveLength(1); }
    expect(m.cleanup).toHaveBeenCalledOnce();
  });
  it('reports an error when both sources fail', async () => {
    m.caption.mockRejectedValue(new Error('primary failed'));
    m.wd.mockRejectedValue(new Error('WD failed'));
    const result = await suggestTagsForCard('a');
    expect(result.ok).toBe(false);
    if (!result.ok) { expect(result.error).toContain('primary failed'); expect(result.error).toContain('WD failed'); }
  });
  it('does not mistake filtered empty model output for usable candidates', async () => {
    m.caption.mockResolvedValue(response);
    const result = await suggestTagsForCard('a', { allowCreate: false });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.sources.primary).toBe('empty');
  });
  it('returns ambiguous WD candidates for review instead of dropping them', async () => {
    m.caption.mockResolvedValue(response);
    m.wd.mockResolvedValue([{ name: 'two women', score: 0.9 }]);
    const result = await suggestTagsForCard('a', { allowCreate: false });
    expect(result.ok).toBe(true);
    if (result.ok) { expect(result.tagIds).toEqual([]); expect(result.ambiguous).toEqual(['two women']); }
  });
  it('keeps exact and WD matches when semantic matching fails without creating unmatched tags', async () => {
    m.prefs.mockResolvedValue({ aiAutoTagEnabled: true, aiAutoTagModelInstalled: true, aiAutoTagWd: true, aiAutoTagQwen: true, aiAutoTagVolume: 50, aiAutoTagPrecision: 50, aiAutoTagCatalogMode: 'reuse_create' });
    m.caption.mockResolvedValue(JSON.stringify({ subjects: ['портрет', 'лес'], setting: [], lighting: [], composition: [], palette: [], style: [], materials: [], mood: [] }));
    m.embed.mockRejectedValue(new Error('embedding unavailable'));
    const result = await suggestTagsForCard('a');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tagIds).toEqual(['a', 'b']);
      expect(result.sources.matching).toBe('error');
      expect(result.createdCount).toBe(0);
      expect(result.proposedNew).toEqual([]);
    }
  });
  it('uses the cache for background work but never for read-only suggestions', async () => {
    m.activeRoot.mockReturnValue(path.resolve('library'));
    m.db.mockReturnValue({});
    await suggestTagsForCard('a', { cacheWd: true });
    expect(m.cached).toHaveBeenCalledOnce();
    await suggestTagsForCard('a', { cacheWd: true, allowCreate: false });
    expect(m.cached).toHaveBeenCalledOnce();
    expect(m.wd).toHaveBeenCalledOnce();
  });
});
