import { describe, expect, it, vi } from 'vitest';
import { queryRanking, rankQueryMatch } from '../queryRanking';
import { applySearchCutoff } from '../semanticSearch';
import { getOrBuildAiResultsPage } from '../aiResultsCache';

vi.mock('../../storage/cardRatings', () => ({
  getCardRatingsByIds: () => new Map([['rated', 5]])
}));

describe('search priorities', () => {
  it.each([null, 0.4])('prefers manual tags to fields and fields to automatic tags (%s)', caption => {
    const profile = queryRanking('маяк');
    const score = (manual: string[], fields: string[], automatic: string[]) =>
      rankQueryMatch(profile, 0.4, caption, manual, '', '', fields, automatic);
    const tags = ['маяк'];
    const manual = score(tags, [], []);
    const metadata = score([], ['старый маяк'], []);
    const automatic = score([], [], tags);
    expect(manual).toBeGreaterThan(metadata);
    expect(metadata).toBeGreaterThan(automatic);
    expect(automatic).toBeGreaterThan(score([], [], []));
    expect(score(tags, tags, tags)).toBe(manual);
  });

  it('scopes before top K and never fills an empty scope', () => {
    const rows = [{ cardId: 'other', score: 0.9 }, { cardId: 'inside', score: 0.7 }];
    const options = { topK: 1, minScore: 0.5 };
    expect(applySearchCutoff(rows, { ...options, include: id => id === 'inside' })).toEqual([rows[1]]);
    expect(applySearchCutoff(rows, { ...options, include: () => false })).toEqual([]);
  });

  it('stars break near ties only after the threshold', () => {
    const first = (score: number, minScore = 0.49) => applySearchCutoff(
      [{ cardId: 'best', score: 0.5 }, { cardId: 'rated', score }],
      { minScore, topK: 1 }, {} as NonNullable<Parameters<typeof applySearchCutoff>[2]>
    )[0].cardId;
    expect(first(0.495)).toBe('rated');
    expect(first(0.489)).toBe('best');
    expect(first(0.47, 0.4)).toBe('best');
  });

  it('refreshes mutable metadata on a new search but reuses pages', async () => {
    const build = vi.fn().mockResolvedValueOnce(['a', 'b']).mockResolvedValueOnce(['b', 'a']);
    const page = (offset: number) => getOrBuildAiResultsPage('priority', offset, 1, build);
    expect(await page(0)).toEqual(['a']);
    expect(await page(1)).toEqual(['b']);
    expect(await page(0)).toEqual(['b']);
  });
});
