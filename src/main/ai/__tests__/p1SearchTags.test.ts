import { describe, expect, it } from 'vitest';
import { parseTagGroups, selectTagGroups, tagFields, tagResponseFormat } from '../structuredTags';
import { relevance, rerankHead, rerankRequest } from '../rerankerCore';

const frame = (overrides: Record<string, unknown>) => parseTagGroups(JSON.stringify({
  ...Object.fromEntries(tagFields.map(field => [field, []])),
  ...overrides
}));

describe('structured tag generation', () => {
  it('requires all fields and rejects invalid model output', () => {
    expect(tagResponseFormat.json_schema.schema.required).toEqual(tagFields);
    expect(() => parseTagGroups('{}')).toThrow();
    expect(() => frame({ subjects: 'кот' })).toThrow();
    expect(() => frame({ palette: [null] })).toThrow();
  });

  it('filters broken labels and normalizes separators', () => {
    expect(frame({ subjects: ['стaircase', 'кот', 'тёмный_фон', 'город: школа'] }).subjects)
      .toEqual(['кот', 'тёмный фон']);
  });

  it('shares the limit between frames and fields and deduplicates across them', () => {
    const groups = selectTagGroups([
      frame({ subjects: ['Кот', 'диван'], setting: ['Кухня'] }),
      frame({ subjects: ['кот'], palette: ['белый'] })
    ], 3);
    expect(Object.values(groups).flat()).toEqual(['Кот', 'Кухня', 'белый']);
  });
});

describe('multimodal reranker', () => {
  it('sends an image and computes the normalized binary score', () => {
    expect(JSON.stringify(rerankRequest('кот', 'data:image/jpeg;base64,abc'))).toContain('image_url');
    expect(relevance([{ token: 'no', prob: 0.1 },
      { token: 'yes', prob: 0.4 }])).toBeCloseTo(0.8);
    expect(() => relevance([])).toThrow();
  });

  it('only reorders the shortlist, preserving scores and the original array', async () => {
    const hits = ['a', 'b', 'c'].map((cardId, i) => ({ cardId, score: 1 - i / 10 }));
    const result = await rerankHead(hits, async id => id === 'a' ? 0 : 1, 2);
    expect(result).toEqual([hits[1], hits[0], hits[2]]);
    expect(hits[0].cardId).toBe('a');
    expect(await rerankHead(hits, async id => id === 'a' ? 0.49 : 0.51, 2)).toEqual(hits);
  });
});
