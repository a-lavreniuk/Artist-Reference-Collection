import { describe, expect, it } from 'vitest';
import { queryRanking, rankQueryMatch, siglipImageScore, siglipTextScore } from '../queryRanking';
import { resolveSearchCutoff } from '../searchStrictness';

describe('adaptive query ranking', () => {
  it.each([
    ['красно-оранжевая палитра', 'palette'],
    ['black and white', 'palette'],
    ['контровое освещение', 'visual'],
    ['вид сверху', 'visual'],
    ['close-up portrait', 'visual'],
    ['человек держит меч левой рукой', 'scene'],
    ['a girl standing behind a horse', 'scene'],
    ['надпись «GAME OVER»', 'lettering'],
    ['text "EXIT"', 'lettering'],
    ['текстура камня', 'general'],
    ['средневековый кузнец', 'general'],
    ['девушка стоит спиной, контровой свет', 'general']
  ])('%s → %s', (query, expected) => {
    const profile = queryRanking(query);
    expect(profile.intent).toBe(expected);
    expect(profile.visual + profile.caption).toBeCloseTo(1);
  });

  it('changes the relative order of visual and caption matches', () => {
    const rank = (q: string, a: number, b: number) => rankQueryMatch(queryRanking(q), a, b, [], '');
    expect(rank('палитра', 0.6, 0.2)).toBeGreaterThan(rank('палитра', 0.2, 0.6));
    expect(rank('держит меч', 0.6, 0.2)).toBeLessThan(rank('держит меч', 0.2, 0.6));
  });

  it('boosts an exact visible phrase even without a caption vector', () => {
    const profile = queryRanking('надпись «GAME OVER»');
    expect(profile.terms).toBe('GAME OVER');
    expect(rankQueryMatch(profile, 0.1, null, [], 'Game Over'))
      .toBeGreaterThan(rankQueryMatch(profile, 0.25, null, [], 'надпись'));
    expect(rankQueryMatch(profile, 0.1, null, [], '')).toBeCloseTo(0.1);
  });

  it('calibrates image queries separately from text', () => {
    const cutoff = resolveSearchCutoff('light', 50).minScore;
    expect(siglipImageScore(0.839)).toBeGreaterThan(cutoff);
    expect(siglipImageScore(0.665)).toBeLessThan(cutoff);
    expect(siglipImageScore(1)).toBe(1);
  });

  it('keeps reference matches above the default cutoff and rejects unrelated images', () => {
    const cutoff = resolveSearchCutoff('light', 50).minScore;
    expect(siglipTextScore(0.083)).toBeGreaterThan(cutoff);
    expect(siglipTextScore(0.056)).toBeLessThan(cutoff);
  });
});

describe('bilingual composition search', () => {
  it('prefers complete matches across catalog and analysis over a single strong clue', () => {
    const q = queryRanking('аниме скетч в профиль');
    for (const caption of [null, 0.3]) {
      expect(rankQueryMatch(q, 0.3, caption, ['аниме'], '', 'side profile sketch'))
        .toBeGreaterThan(rankQueryMatch(q, 0.36, caption, ['аниме'], '', 'side profile'));
    }
  });

  it('distinguishes an opposing angle from missing and contradictory evidence', () => {
    const score = (art: string, tags: string[] = []) =>
      rankQueryMatch(queryRanking('вид сверху'), 0.4, 0.4, tags, '', art);
    expect(score('low angle')).toBeLessThan(score(''));
    expect(score('overhead lighting')).toBe(score(''));
    expect(score('low angle', ['high angle'])).toBeGreaterThan(score('low angle'));
    expect(score('high angle')).toBeGreaterThan(score('high angle low angle'));
    expect(score('high angle')).toBeGreaterThan(score('high angle low camera angle'));
  });

  it('prefers measured monochrome over a generated label alone', () => {
    const q = queryRanking('чёрно-белый рисунок');
    expect(rankQueryMatch(q, 0.3, null, [], '', 'black and white monochrome'))
      .toBeGreaterThan(rankQueryMatch(q, 0.3, null, [], '', 'monochrome'));
  });

  it('distinguishes drawing materials and accepts mixed techniques', () => {
    for (const [q, right, wrong] of [['карандашный скетч', 'pencil', 'ink'], ['ink line drawing', 'ink', 'pencil']]) {
      const score = (medium: string) => rankQueryMatch(queryRanking(q), 0.3, null, [], '', 'line art sketch ' + medium);
      expect(score(right)).toBeGreaterThan(score(wrong));
      expect(score('pencil ink')).toBeGreaterThan(score(wrong));
    }
  });
  it('keeps literal text and exclusions out of expansion', () => {
    expect(queryRanking('надпись «вид сверху»').english).toBe('');
    expect(queryRanking('портрет без очков').english).toBe('portrait');
    expect(queryRanking('текстура камня').english).toBe('');
  });

  it('distinguishes camera direction and rewards translated evidence', () => {
    const profile = queryRanking('вид снизу');
    expect(profile.english).toContain('low angle');
    expect(rankQueryMatch(profile, 0.3, 0.3, ['low angle'], ''))
      .toBeGreaterThan(rankQueryMatch(profile, 0.3, 0.3, ['high angle'], ''));
    expect(queryRanking('Лицо занимает почти весь кадр').english).toContain('close-up');
    expect(queryRanking('средний план').intent).toBe('visual');
    expect(queryRanking('деревья на заднем плане').english).not.toContain('wide shot');
  });
});
