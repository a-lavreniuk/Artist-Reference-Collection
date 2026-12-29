import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type Database from 'better-sqlite3';

const mocks = vi.hoisted(() => ({ generate: vi.fn(), visual: vi.fn(), resolve: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: () => 'profile' } }));
vi.mock('../llamaCppBridge', () => ({ captionImageViaServer: mocks.generate }));
vi.mock('../qwenTags', () => ({ resolveQwenTags: mocks.resolve }));
vi.mock('../artVisualMetrics', () => ({ analyzeVisualMetrics: mocks.visual }));
import { analyzeArtCard, countArtAnalysisStatuses, getArtSearchText, listMissingArtAnalysis, parseArtDescription, parseArtMediumFallback, resetUnknownArtAnalysis } from '../artAnalysis';

const response = JSON.stringify({ categories: ['anime'], medium: [], style: [], technique: [], subjects: [], composition: [], lighting: [], colors: [], mood: [] });
describe('resumable art analysis', () => {
  beforeEach(() => {
    mocks.resolve.mockReturnValue({ weights: 'model', projector: 'projector' });
    mocks.visual.mockResolvedValue({ meanRgb: [10, 10, 10], brightness: 0.1, contrast: 0.01, saturation: 0, monochromeFraction: 1, lineDensity: 0 });
    mocks.generate.mockReset();
  });
  it('retains visual analysis after failure and resumes without changing other cards', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec("PRAGMA foreign_keys=ON; CREATE TABLE cards(id TEXT PRIMARY KEY, type TEXT, is_deleted INTEGER); INSERT INTO cards VALUES ('a','image',0),('b','image',0),('c','video',0),('d','image',1)");
    const db = raw as unknown as Database.Database;
    expect(listMissingArtAnalysis(db, 10, true)).toEqual(['a', 'b']);
    mocks.generate.mockRejectedValueOnce(new Error('interrupted')).mockResolvedValue(response);
    await expect(analyzeArtCard(db, 'a', 'a.jpg', {})).rejects.toThrow('interrupted');
    expect(listMissingArtAnalysis(db, 10, false)).toEqual(['b']);
    expect(listMissingArtAnalysis(db, 10, true)).toEqual(['a', 'b']);
    await analyzeArtCard(db, 'a', 'a.jpg', {});
    expect(listMissingArtAnalysis(db, 10, true)).toEqual(['b']);
    expect(getArtSearchText(db).get('a')).toContain('anime');
    await analyzeArtCard(db, 'a', 'a.jpg', {});
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    raw.close();
  });
  it('rejects incomplete or malformed structured output', () => {
    expect(() => parseArtDescription('{"categories":["anime"]}')).toThrow();
    expect(() => parseArtDescription('not json')).toThrow();
    expect(parseArtDescription(response).categories).toEqual(['anime']);
  });
  it('retries legacy empty analysis once and stores a strictly parsed medium', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec("CREATE TABLE cards(id TEXT PRIMARY KEY, type TEXT, is_deleted INTEGER); INSERT INTO cards VALUES ('a','image',0)");
    const db = raw as unknown as Database.Database;
    listMissingArtAnalysis(db, 10, true);
    const empty = JSON.stringify({ categories: [], medium: [], style: [], technique: [], subjects: [], composition: [], lighting: [], colors: [], mood: [] });
    raw.prepare('INSERT INTO card_art_analysis(card_id,version,visual_json,description_json,updated_at) VALUES (?,?,?,?,?)').run('a', 2, '{}', empty, 'now');
    expect(listMissingArtAnalysis(db, 10, true)).toEqual(['a']);
    mocks.generate.mockResolvedValueOnce(empty).mockResolvedValueOnce('PHOTO');
    await analyzeArtCard(db, 'a', 'a.jpg', {});
    const row = raw.prepare('SELECT description_json,description_status FROM card_art_analysis').get() as { description_json: string; description_status: string };
    expect(row.description_status).toBe('fallback');
    expect(countArtAnalysisStatuses(db)).toEqual({ unknown: 0, fallback: 1 });
    expect(parseArtDescription(row.description_json).categories).toEqual(['photograph']);
    expect(listMissingArtAnalysis(db, 10, true)).toEqual([]);
    raw.close();
  });
  it('records an unknown medium without inventing a category or retrying endlessly', async () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec("CREATE TABLE cards(id TEXT PRIMARY KEY, type TEXT, is_deleted INTEGER); INSERT INTO cards VALUES ('a','image',0)");
    const db = raw as unknown as Database.Database;
    const empty = JSON.stringify({ categories: [], medium: [], style: [], technique: [], subjects: [], composition: [], lighting: [], colors: [], mood: [] });
    mocks.generate.mockResolvedValueOnce(empty).mockResolvedValueOnce('UNCERTAIN');
    await analyzeArtCard(db, 'a', 'a.jpg', {});
    expect(raw.prepare('SELECT description_status,description_json FROM card_art_analysis').get()).toMatchObject({ description_status: 'empty', description_json: null });
    expect(countArtAnalysisStatuses(db)).toEqual({ unknown: 1, fallback: 0 });
    expect(listMissingArtAnalysis(db, 10, true)).toEqual([]);
    resetUnknownArtAnalysis(db);
    expect(listMissingArtAnalysis(db, 10, true)).toEqual(['a']);
    expect(parseArtMediumFallback('This looks like PHOTO')).toBeNull();
    raw.close();
  });
});
