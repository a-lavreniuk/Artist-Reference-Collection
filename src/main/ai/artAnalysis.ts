import type Database from 'better-sqlite3';
import { app } from 'electron';
import { analyzeVisualMetrics, type ArtVisualMetrics } from './artVisualMetrics';
import { captionImageViaServer } from './llamaCppBridge';
import { resolveQwenTags } from './qwenTags';
import type { AiResourceSettings } from './types';

export const ART_ANALYSIS_VERSION = 2;
export type ArtDescription = {
  categories: string[]; medium: string[]; style: string[]; technique: string[];
  subjects: string[]; composition: string[]; lighting: string[]; colors: string[]; mood: string[];
};
export const artFields = ['categories', 'medium', 'style', 'technique', 'subjects', 'composition', 'lighting', 'colors', 'mood'] as const;
const keys = artFields;
export const artResponseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'art_analysis', strict: true,
    schema: {
      type: 'object', properties: Object.fromEntries(artFields.map(k => [k, { type: 'array', items: { type: 'string' }, maxItems: 5 }])),
      required: artFields, additionalProperties: false
    }
  }
};
export const ART_ANALYSIS_PROMPT = `Analyze the image for an artist's reference library. Return only a JSON object with arrays of short English phrases in these fields: categories, medium, style, technique, subjects, composition, lighting, colors, mood. Categories can contain multiple labels such as photograph, digital painting, sketch, line art, anime, manga, 3d render, illustration, graphic design. Pay special attention to unfinished drawings, pencil strokes, rough lines or drawn outlines: use sketch for unfinished drawings and line art for images dominated by drawn outlines. Do not label every illustration anime or manga unless stylistic evidence is visible. Include camera angle and framing under composition. Use empty arrays for uncertain details. Do not infer artist names.`;
export const ART_MEDIUM_FALLBACK_PROMPT = 'Classify only the visual medium as PHOTO, ILLUSTRATION, THREE_D, or UNCERTAIN. Do not describe the content. Reply with exactly one label.';

export function hasArtDescription(description: ArtDescription): boolean {
  return artFields.some(key => description[key].length > 0);
}

export function parseArtMediumFallback(raw: string): ArtDescription | null {
  const label = raw.trim().replace(/[.!]$/, '').toUpperCase();
  const medium: Record<string, string> = { PHOTO: 'photograph', ILLUSTRATION: 'illustration', THREE_D: '3d render' };
  if (!medium[label]) return null;
  const result = Object.fromEntries(artFields.map(key => [key, []])) as unknown as ArtDescription;
  result.categories = [medium[label]];
  return result;
}

export function parseArtDescription(raw: string): ArtDescription {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const parsed: unknown = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid artistic analysis');
  const data = parsed as Record<string, unknown>;
  if (!keys.every(key => Array.isArray(data[key]) && (data[key] as unknown[]).every(x => typeof x === 'string'))) throw new Error('Missing artistic analysis fields');
  return Object.fromEntries(keys.map(key => [key, Array.isArray(data[key])
    ? (data[key] as unknown[]).filter((x): x is string => typeof x === 'string').map(x => x.trim().slice(0, 100)).filter(Boolean).slice(0, 16)
    : []])) as ArtDescription;
}

export function ensureArtAnalysisSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS card_art_analysis (
    card_id TEXT PRIMARY KEY NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, visual_json TEXT NOT NULL, description_json TEXT,
    updated_at TEXT NOT NULL
  )`);
  const columns = db.prepare('PRAGMA table_info(card_art_analysis)').all() as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'description_status')) {
    db.exec('ALTER TABLE card_art_analysis ADD COLUMN description_status TEXT');
  }
}

// Old versions treated a JSON object containing only empty arrays as complete.
const pendingDescription = `(a.description_status IS NULL AND (a.description_json IS NULL OR
  CASE WHEN json_valid(a.description_json) THEN NOT EXISTS (
    SELECT 1 FROM json_tree(a.description_json) WHERE type = 'text' AND trim(value) != ''
  ) ELSE 1 END))`;

/** Use the stored per-card version as a durable checkpoint. */
export function listMissingArtAnalysis(db: Database.Database, limit: number, requireDescription: boolean): string[] {
  ensureArtAnalysisSchema(db);
  return (db.prepare(`SELECT c.id FROM cards c LEFT JOIN card_art_analysis a ON a.card_id = c.id
    WHERE c.type = 'image' AND c.is_deleted = 0
      AND (a.card_id IS NULL OR a.version != ? OR (? = 1 AND ${pendingDescription}))
    ORDER BY c.id LIMIT ?`).all(ART_ANALYSIS_VERSION, requireDescription ? 1 : 0, limit) as Array<{ id: string }>).map(r => r.id);
}

export function countCompletedArtAnalysis(db: Database.Database, requireDescription: boolean): number {
  ensureArtAnalysisSchema(db);
  return (db.prepare(`SELECT COUNT(*) AS n FROM cards c JOIN card_art_analysis a ON a.card_id = c.id
    WHERE c.type = 'image' AND c.is_deleted = 0 AND a.version = ?
      AND (? = 0 OR NOT ${pendingDescription})`).get(ART_ANALYSIS_VERSION, requireDescription ? 1 : 0) as { n: number }).n;
}

export function countArtAnalysisStatuses(db: Database.Database): { unknown: number; fallback: number } {
  ensureArtAnalysisSchema(db);
  const row = db.prepare(`SELECT
    SUM(CASE WHEN a.description_status = 'empty' THEN 1 ELSE 0 END) AS unknown,
    SUM(CASE WHEN a.description_status = 'fallback' THEN 1 ELSE 0 END) AS fallback
    FROM cards c JOIN card_art_analysis a ON a.card_id = c.id
    WHERE c.type = 'image' AND c.is_deleted = 0 AND a.version = ?`).get(ART_ANALYSIS_VERSION) as { unknown: number | null; fallback: number | null };
  return { unknown: row.unknown ?? 0, fallback: row.fallback ?? 0 };
}

/** An explicit reindex retries previously indeterminate results, without a busy loop. */
export function resetUnknownArtAnalysis(db: Database.Database): void {
  ensureArtAnalysisSchema(db);
  db.prepare("UPDATE card_art_analysis SET description_status = NULL WHERE version = ? AND description_status = 'empty'").run(ART_ANALYSIS_VERSION);
}

export function getArtSearchText(db: Database.Database): Map<string, string> {
  ensureArtAnalysisSchema(db);
  const rows = db.prepare('SELECT card_id, visual_json, description_json FROM card_art_analysis WHERE version = ?').all(ART_ANALYSIS_VERSION) as Array<{ card_id: string; visual_json: string; description_json: string | null }>;
  const result = new Map<string, string>();
  for (const row of rows) {
    try {
      const m = JSON.parse(row.visual_json) as ArtVisualMetrics;
      const terms = [m.monochromeFraction >= 0.95 ? 'black and white monochrome' : '',
        m.contrast >= 0.25 ? 'high contrast' : m.contrast < 0.1 ? 'low contrast' : '',
        m.saturation < 0.12 ? 'desaturated' : '', m.brightness < 0.25 ? 'dark' : m.brightness > 0.75 ? 'bright' : ''];
      if (row.description_json) terms.push(...Object.values(parseArtDescription(row.description_json)).flat());
      result.set(row.card_id, terms.join(' '));
    } catch { /* Skip invalid records. */ }
  }
  return result;
}

export async function analyzeArtCard(db: Database.Database, cardId: string, image: string, resources: AiResourceSettings): Promise<void> {
  ensureArtAnalysisSchema(db);
  const prior = db.prepare('SELECT version, visual_json, description_json, description_status FROM card_art_analysis WHERE card_id = ?').get(cardId) as { version: number; visual_json: string; description_json: string | null; description_status: string | null } | undefined;
  if (prior?.version === ART_ANALYSIS_VERSION) {
    if (prior.description_status) return;
    try { if (prior.description_json && hasArtDescription(parseArtDescription(prior.description_json))) return; } catch { /* retry invalid legacy data */ }
  }
  const visual: ArtVisualMetrics = await analyzeVisualMetrics(image);
  const model = resolveQwenTags(app.getPath('userData'));
  let description: ArtDescription | null = null;
  db.prepare(`INSERT INTO card_art_analysis (card_id, version, visual_json, description_json, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET version=excluded.version,
    visual_json=excluded.visual_json, description_json=CASE WHEN card_art_analysis.version != excluded.version THEN NULL ELSE card_art_analysis.description_json END,
    description_status=NULL, updated_at=excluded.updated_at`)
    .run(cardId, ART_ANALYSIS_VERSION, JSON.stringify(visual), description ? JSON.stringify(description) : null, new Date().toISOString());
  if (model) {
    const raw = await captionImageViaServer(app.getPath('userData'), model.weights, model.projector, image, resources, ART_ANALYSIS_PROMPT, undefined, 'art');
    try { description = parseArtDescription(raw); } catch { description = null; }
    let status = 'complete';
    if (!description || !hasArtDescription(description)) {
      const medium = await captionImageViaServer(app.getPath('userData'), model.weights, model.projector, image, resources, ART_MEDIUM_FALLBACK_PROMPT);
      description = parseArtMediumFallback(medium);
      status = description ? 'fallback' : 'empty';
    }
    db.prepare('UPDATE card_art_analysis SET description_json = ?, description_status = ?, updated_at = ? WHERE card_id = ?')
      .run(description ? JSON.stringify(description) : null, status, new Date().toISOString(), cardId);
  }
}
