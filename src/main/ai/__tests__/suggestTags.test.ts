import { describe, expect, it } from 'vitest';

import {
  acceptsTagMatch,
  matchCandidatesExact,
  normalizeTagCandidate,
  parseTagCandidates,
  tagMatchTexts,
  volumeParamsForAutoTag
} from '../suggestTagsCore';

describe('suggestTags parse and match', () => {
  it('does not turn a broad people description into a specific catalog concept', () => {
    const specific = [{ id: '1', name: 'specific scene', description: 'две женщины, другое описание' }];
    expect(matchCandidatesExact(['две женщины'], specific)).toEqual({ matched: [], unmatched: [], ambiguous: ['две женщины'] });
    const general = [...specific, { id: '2', name: 'две женщины' }];
    expect(matchCandidatesExact(['две женщины'], general).matched.map(m => m.tagId)).toEqual(['2']);
  });
  it('rejects uncertain E5 matches even if the runner-up falls below threshold', () => {
    expect(acceptsTagMatch(0.93, 0.926, 0.93)).toBe(false);
    expect(acceptsTagMatch(0.929, 0.8, 0.93)).toBe(false);
    expect(acceptsTagMatch(0.93, 0.92, 0.93)).toBe(true);
  });

  it('normalizes candidate names', () => {
    expect(normalizeTagCandidate('  Портрет  Женщины ')).toBe('портрет женщины');
  });

  it('parses comma-separated JoyCaption output', () => {
    expect(parseTagCandidates('портрет, закат, плёнка, cinematic')).toEqual([
      'портрет',
      'закат',
      'плёнка',
      'cinematic'
    ]);
  });

  it('parses numbered and bulleted lists', () => {
    expect(parseTagCandidates('1. портрет\n2. студия\n- мягкий свет')).toEqual([
      'портрет',
      'студия',
      'мягкий свет'
    ]);
  });

  it('strips category prefixes from JoyCaption doubled tags', () => {
    expect(
      parseTagCandidates(
        'жанр: эротика, персонаж: красные волосы, стиль: цифровая иллюстрация, kemomimi-chan (naga u)'
      )
    ).toEqual(['эротика', 'красные волосы', 'цифровая иллюстрация', 'kemomimi-chan (naga u)']);
    expect(parseTagCandidates('composition: center, mood: dark')).toEqual(['center', 'dark']);
  });

  it('exact-matches translated variants against English catalog tags', () => {
    const alternateNames = new Map<string, string[]>([['фотография', ['photography']]]);
    const { matched, unmatched } = matchCandidatesExact(
      ['фотография', 'женщина'],
      [
        { id: 't1', name: 'photography' },
        { id: 't2', name: 'female' }
      ],
      { alternateNames }
    );
    expect(matched.map((m) => m.tagId)).toEqual(['t1']);
    expect(unmatched).toEqual(['женщина']);
  });

  it('exact-matches catalog tags by name case-insensitively', () => {
    const { matched, unmatched } = matchCandidatesExact(
      ['Портрет', 'неизвестно', 'закат'],
      [
        { id: 't1', name: 'портрет' },
        { id: 't2', name: 'Закат' }
      ]
    );
    expect(matched.map((m) => m.tagId)).toEqual(['t1', 't2']);
    expect(unmatched).toEqual(['неизвестно']);
  });

  it('nameOnly skips fuzzy description match (WD English tags)', () => {
    const { matched, unmatched } = matchCandidatesExact(
      ['solo', 'simple background'],
      [
        {
          id: 't1',
          name: 'Портрет',
          description: 'solo portrait on simple background'
        }
      ],
      { nameOnly: true }
    );
    expect(matched).toHaveLength(0);
    expect(unmatched).toEqual(['solo', 'simple background']);
  });

  it('uses a standalone alias but blocks fragments of descriptive prose', () => {
    const { matched, unmatched, ambiguous } = matchCandidatesExact(
      ['студийный свет', 'плёнка'],
      [
        {
          id: 't1',
          name: 'свет',
          description: 'Студийный свет. Мягкие тени и контровой акцент на лице модели.'
        },
        {
          id: 't2',
          name: 'film look',
          description: 'плёнка'
        }
      ]
    );
    expect(matched.map((m) => m.tagId)).toEqual(['t2']);
    expect(unmatched).toEqual([]);
    expect(ambiguous).toEqual(['студийный свет']);
  });

  it('prefers a standalone translation over a mention in another description', () => {
    const tags = [
      { id: 'a', name: 'portrait', description: 'Женщина стоит около окна.' },
      { id: 'b', name: 'female', description: 'Женщина' },
      { id: 'c', name: 'hair', description: 'Брюнет, чёрные волосы' }
    ];
    const result = matchCandidatesExact(['женщина', 'окна', 'черные волосы'], tags);
    expect(result.matched.map(x => x.tagId)).toEqual(['b']);
    expect(result.unmatched).toEqual(['окна']);
    expect(result.ambiguous).toEqual(['черные волосы']);
  });

  it('does not resolve an ambiguous alias by catalog order or create a duplicate', () => {
    const tags = [
      { id: 'a', name: 'chair', description: 'Стул, сиденье' },
      { id: 'b', name: 'bench', description: 'Скамья, сиденье' }
    ];
    const result = matchCandidatesExact(['chair', 'стул', 'сиденье'], tags);
    expect(result.matched.map(x => x.tagId)).toEqual(['a']);
    expect(result.unmatched).toEqual([]);
    expect(result.ambiguous).toEqual(['стул', 'сиденье']);
  });

  it('does not embed descriptive prose as a synonym', () => {
    const texts = tagMatchTexts({
      id: 't1',
      name: 'портрет',
      description: 'Женский портрет. Крупный план, мягкий свет.'
    });
    expect(texts.some((t) => /портрет/i.test(t))).toBe(true);
    expect(texts).toEqual(['портрет']);
    expect(tagMatchTexts({ id: 't2', name: 'portrait', description: 'портрет' })).toEqual(['portrait', 'портрет']);
  });

  it('exports auto-created category name', async () => {
    const { AUTO_CREATED_CATEGORY_NAME } = await import('../suggestTagsCore');
    expect(AUTO_CREATED_CATEGORY_NAME).toBe('Автоматически созданные метки');
  });

  it('maps volume to candidate limits', () => {
    expect(volumeParamsForAutoTag(90, 75)).toEqual({
      maxCandidates: 16, promptCount: 16, minSimilarity: 0.965
    });
    expect(volumeParamsForAutoTag(90, 100).minSimilarity).toBe(1);
    expect(volumeParamsForAutoTag(90, 0).minSimilarity).toBe(0.86);
    expect(volumeParamsForAutoTag(10).maxCandidates).toBe(5);
    expect(volumeParamsForAutoTag(10).minSimilarity).toBe(0.93);
    expect(volumeParamsForAutoTag(50).maxCandidates).toBe(10);
    expect(volumeParamsForAutoTag(50).minSimilarity).toBe(0.93);
    expect(volumeParamsForAutoTag(90).maxCandidates).toBe(16);
    expect(volumeParamsForAutoTag(90).minSimilarity).toBe(0.93);
  });

  it('picks up to three video frame offsets', async () => {
    const { videoFrameOffsetsMs } = await import('../suggestTagsCore');
    expect(videoFrameOffsetsMs(800)).toEqual([0]);
    expect(videoFrameOffsetsMs(4000)).toEqual([0, 2000]);
    expect(videoFrameOffsetsMs(20_000)).toEqual([3000, 10_000, 17_000]);
    expect(videoFrameOffsetsMs(null).length).toBe(3);
  });
});
