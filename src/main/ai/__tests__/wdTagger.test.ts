import { describe, expect, it } from 'vitest';
import { matchCandidatesExact } from '../suggestTagsCore';
import { matchWdCatalog, selectWdGeneralTags } from '../wdTaggerCore';

describe('WD Tagger candidates', () => {
  it('only exposes general tags at the threshold in confidence order', () => {
    const tags = [
      { name: 'long_hair', category: 0 }, { name: 'artist_name', category: 4 },
      { name: 'explicit', category: 9 }, { name: 'short_hair', category: 0 }
    ];
    expect(selectWdGeneralTags(tags, Float32Array.from([0.75, 0.99, 0.98, 0.5]), 0.6))
      .toEqual([{ name: 'long hair', score: 0.75 }]);
  });

  it('matches exact catalog aliases, rejecting ambiguous ones', () => {
    const tags = [
      { id: '1', name: 'Длинные волосы', description: 'long hair' },
      { id: '2', name: 'Девушка', description: 'girl' },
      { id: '3', name: 'Девочка', description: 'girl' }
    ];
    const result = matchCandidatesExact(['long hair', 'girl', 'unknown'], tags);
    expect(result.matched.map(x => x.tagId)).toEqual(['1']);
    expect(result.unmatched).toEqual(['unknown']);
    expect(result.ambiguous).toEqual(['girl']);
  });

  it('keeps WD confidence, avoids duplicate catalog entries and ignores unknown candidates', () => {
    const tags = [
      { id: '1', name: 'Длинные волосы', description: 'long hair' },
      { id: '2', name: 'Взгляд', description: 'looking at viewer' }
    ];
    expect(matchWdCatalog([
      { name: 'long hair', score: 0.7 }, { name: 'looking at viewer', score: 0.9 },
      { name: 'long hair', score: 0.8 }, { name: 'unknown', score: 0.99 }
    ], tags, new Set(['2']))).toEqual([
      { tagId: '1', name: 'Длинные волосы', score: 0.8, via: 'wd' }
    ]);
  });
});
