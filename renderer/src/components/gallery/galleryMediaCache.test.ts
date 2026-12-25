import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardRecord } from '../../services/db';
import {
  __resetMediaServerOriginForTests,
  buildLibraryMediaUrl,
  clearGalleryMediaUrlCache,
  peekCardsSrcMap,
  peekPreloadedCardDetailOriginal,
  preloadCardDetailOriginals,
  resolveCardsSrcMap,
  refreshMediaServerOrigin
} from './galleryMediaCache';

function cardStub(overrides: Partial<CardRecord> = {}): CardRecord {
  return {
    id: 'card-1',
    type: 'image',
    addedAt: '2026-01-01T00:00:00.000Z',
    originalRelativePath: 'cards/card-1/original.jpg',
    thumbRelativePath: 'cards/card-1/Meta/thumb_s.webp',
    thumbSRelativePath: 'cards/card-1/Meta/thumb_s.webp',
    thumbMRelativePath: 'cards/card-1/Meta/thumb_m.webp',
    thumbLRelativePath: 'cards/card-1/Meta/thumb_l.webp',
    tagIds: [],
    collectionIds: [],
    ...overrides
  };
}

describe('galleryMediaCache origin + sect', () => {
  beforeEach(() => {
    clearGalleryMediaUrlCache();
    __resetMediaServerOriginForTests();
    vi.stubGlobal('window', {
      arc: {
        getMediaServerOrigin: vi.fn(() => null as string | null)
      }
    });
  });

  afterEach(() => {
    clearGalleryMediaUrlCache();
    __resetMediaServerOriginForTests();
    vi.unstubAllGlobals();
  });

  it('не закрепляет null origin: после появления HTTP origin URL пересобирается', () => {
    const getOrigin = window.arc.getMediaServerOrigin as ReturnType<typeof vi.fn>;
    getOrigin.mockReturnValueOnce(null);

    const before = buildLibraryMediaUrl('cards/card-1/Meta/thumb_m.webp', 'gallery');
    expect(before).toContain('arc-media://localhost');

    getOrigin.mockReturnValue('http://127.0.0.1:12345');
    const after = buildLibraryMediaUrl('cards/card-1/Meta/thumb_m.webp', 'gallery');
    expect(after).toContain('http://127.0.0.1:12345');
    expect(after).not.toContain('arc-media://localhost');
  });

  it('refreshMediaServerOrigin сбрасывает кэш и читает origin заново', () => {
    const getOrigin = window.arc.getMediaServerOrigin as ReturnType<typeof vi.fn>;
    getOrigin.mockReturnValue('http://127.0.0.1:1111');
    expect(buildLibraryMediaUrl('cards/card-1/thumb_s.webp')).toContain('1111');

    getOrigin.mockReturnValue('http://127.0.0.1:2222');
    // Без refresh всё ещё старый origin (валидный кэш).
    expect(buildLibraryMediaUrl('cards/card-1/thumb_s.webp')).toContain('1111');

    refreshMediaServerOrigin();
    expect(buildLibraryMediaUrl('cards/card-1/thumb_s.webp')).toContain('2222');
  });

  it('peekCardsSrcMap для коллекций ставит sect=collections', () => {
    const getOrigin = window.arc.getMediaServerOrigin as ReturnType<typeof vi.fn>;
    getOrigin.mockReturnValue('http://127.0.0.1:9999');

    const map = peekCardsSrcMap([cardStub()], 's', 'collections');
    const href = map['card-1'];
    expect(href).toBeTruthy();
    expect(href).toContain('sect=collections');
    expect(href).toContain('thumb_s.webp');
  });

  it('peekCardsSrcMap для галереи ставит sect=gallery', () => {
    const getOrigin = window.arc.getMediaServerOrigin as ReturnType<typeof vi.fn>;
    getOrigin.mockReturnValue('http://127.0.0.1:9999');

    const map = peekCardsSrcMap([cardStub()], 'm', 'gallery');
    expect(map['card-1']).toContain('sect=gallery');
  });

  it('preloadCardDetailOriginals декодирует оригинал и отдаёт его из peek', async () => {
    const getOrigin = window.arc.getMediaServerOrigin as ReturnType<typeof vi.fn>;
    getOrigin.mockReturnValue('http://127.0.0.1:5555');
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      'Image',
      class {
        decoding = '';
        src = '';
        decode = decode;
      }
    );

    const hrefs = await preloadCardDetailOriginals([cardStub()], 'm');
    expect(hrefs['card-1']).toContain('original.jpg');
    expect(peekPreloadedCardDetailOriginal('card-1')).toBe(hrefs['card-1']);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it('resolves shared legacy paths once and reuses the result in the section', async () => {
    const path = 'legacy/shared.jpg';
    const toFileUrls = vi.fn().mockResolvedValue({ [path]: 'file:///shared.jpg' });
    Object.assign(window.arc, { toFileUrls });
    const cards = ['a', 'b'].map((id) => cardStub({ id, thumbMRelativePath: path }));
    const result = await resolveCardsSrcMap(cards, 'm', 'gallery');
    expect(result).toEqual({ a: 'file:///shared.jpg', b: 'file:///shared.jpg' });
    expect(await resolveCardsSrcMap(cards, 'm', 'gallery')).toEqual(result);
    expect(toFileUrls).toHaveBeenCalledExactlyOnceWith([path]);
  });

  it('limits concurrent decodes across requests and shares overlapping URLs', async () => {
    vi.mocked(window.arc.getMediaServerOrigin).mockReturnValue('http://127.0.0.1:5555');
    let active = 0;
    let peak = 0;
    const decode = vi.fn(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
    });
    vi.stubGlobal('Image', class { decode = decode; });
    const cards = Array.from({ length: 10 }, (_, i) =>
      cardStub({ id: String(i), originalRelativePath: 'cards/' + i + '/original.jpg' })
    );
    await Promise.all([preloadCardDetailOriginals(cards, 'm'), preloadCardDetailOriginals(cards, 'm')]);
    expect(peak).toBe(2);
    expect(decode).toHaveBeenCalledTimes(10);
  });

  it('discards queued originals on close or library change', async () => {
    const decode = vi.fn();
    vi.stubGlobal('Image', class { decode = decode; });
    const controller = new AbortController();
    const first = preloadCardDetailOriginals([cardStub()], 'm', controller.signal);
    controller.abort();
    await first;
    const second = preloadCardDetailOriginals([cardStub()], 'm');
    clearGalleryMediaUrlCache();
    await second;
    expect(decode).not.toHaveBeenCalled();
    expect(peekPreloadedCardDetailOriginal('card-1')).toBeUndefined();
  });
});
