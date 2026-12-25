import { describe, expect, it } from 'vitest';

import type { GalleryFilterStats } from '../galleryFilterStats';
import { buildGalleryFilterStatsCacheKey, filterStatsRevision, invalidateGalleryFilterStatsCache,
  getCachedGalleryFilterStats, setCachedGalleryFilterStats } from '../galleryFilterStatsCache';

describe('buildGalleryFilterStatsCacheKey', () => {
  it('reuses recent views but rejects a late result after editing a card', () => {
    const revision = filterStatsRevision();
    const stats = { hasVideo: true } as GalleryFilterStats;
    setCachedGalleryFilterStats('root', 'all', stats, revision);
    setCachedGalleryFilterStats('root', 'trash', stats, revision);
    expect(getCachedGalleryFilterStats('root', 'all')).toBe(stats);
    expect(getCachedGalleryFilterStats('other', 'all')).toBeNull();
    invalidateGalleryFilterStatsCache();
    setCachedGalleryFilterStats('root', 'all', stats, revision);
    expect(getCachedGalleryFilterStats('root', 'all')).toBeNull();
  });

  it('does not collide library feed (null moodboard) with empty moodboard ([])', () => {
    const library = buildGalleryFilterStatsCacheKey({
      libraryScope: 'all',
      moodboardCardIds: null
    });
    const emptyMoodboard = buildGalleryFilterStatsCacheKey({
      libraryScope: 'all',
      moodboardCardIds: []
    });
    expect(library).not.toBe(emptyMoodboard);
  });

  it('treats undefined moodboard like null (library feed)', () => {
    const a = buildGalleryFilterStatsCacheKey({ libraryScope: 'all' });
    const b = buildGalleryFilterStatsCacheKey({ libraryScope: 'all', moodboardCardIds: null });
    expect(a).toBe(b);
  });
});
