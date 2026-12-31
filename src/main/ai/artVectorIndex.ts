import { createHash } from 'crypto';
import type Database from 'better-sqlite3';
import { ART_ANALYSIS_VERSION, ensureArtAnalysisSchema, parseArtDescription } from './artAnalysis';
import { cosineSimilarity } from '../storage/cardEmbeddings';

export const ART_VECTOR_VERSION = 1;
/** Retained after a paired visual evaluation. See docs/ai/p1-multivector-calibration.md. */
export const ART_VECTOR_RANK_SCALE = 0.15;
export const ART_VECTOR_RANK_MIN = -0.02;
export const ART_VECTOR_RANK_MAX = 0.04;
export const ART_VECTOR_LAYERS = ['subject', 'style', 'composition', 'light_color'] as const;
export type ArtVectorLayer = typeof ART_VECTOR_LAYERS[number];
export type ArtVectorEntry = { cardId: string; layer: ArtVectorLayer; vector: Float32Array };

export function artVectorTexts(raw: string): Record<ArtVectorLayer, string> {
  const d = parseArtDescription(raw);
  const join = (...parts: string[][]) => parts.flat().join(', ').trim();
  return { subject: join(d.subjects), style: join(d.categories, d.medium, d.style, d.technique),
    composition: join(d.composition), light_color: join(d.lighting, d.colors, d.mood) };
}

export function artVectorFingerprint(raw: string, modelId: string): string {
  return createHash('sha256').update(`${ART_VECTOR_VERSION}\0${modelId}\0${raw}`).digest('hex');
}

export function ensureArtVectorSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS card_art_vectors (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL, layer TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY (card_id, model_id, layer)
  );
  CREATE TABLE IF NOT EXISTS card_art_vector_meta (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL, version INTEGER NOT NULL, source_hash TEXT NOT NULL,
    PRIMARY KEY (card_id, model_id)
  );
  CREATE TABLE IF NOT EXISTS card_art_vector_text_cache (
    model_id TEXT NOT NULL, text_hash TEXT NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY (model_id, text_hash)
  );`);
}

function textFingerprint(text: string): string {
  return createHash('sha256').update(`${ART_VECTOR_VERSION}\0${text}`).digest('hex');
}

export function getCachedArtVector(db: Database.Database, modelId: string, text: string): Float32Array | undefined {
  ensureArtVectorSchema(db);
  const row = db.prepare('SELECT vector FROM card_art_vector_text_cache WHERE model_id = ? AND text_hash = ?')
    .get(modelId, textFingerprint(text)) as { vector: Buffer } | undefined;
  if (!row?.vector.byteLength || row.vector.byteLength % 4) return undefined;
  const buffer = Buffer.from(row.vector);
  return new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
}

export function listArtVectorCandidates(db: Database.Database, modelId: string, limit: number): Array<{ cardId: string; raw: string }> {
  ensureArtVectorSchema(db);
  const rows = db.prepare(`SELECT c.id AS cardId, a.description_json AS raw, m.version, m.source_hash AS sourceHash
    FROM cards c JOIN card_art_analysis a ON a.card_id = c.id
    LEFT JOIN card_art_vector_meta m ON m.card_id = c.id AND m.model_id = ?
    WHERE c.type = 'image' AND c.is_deleted = 0 AND a.version = ? AND a.description_json IS NOT NULL
    ORDER BY c.id`).iterate(modelId, ART_ANALYSIS_VERSION) as Iterable<{ cardId: string; raw: string; version: number | null; sourceHash: string | null }>;
  const result: Array<{ cardId: string; raw: string }> = [];
  for (const row of rows) {
    if (row.version !== ART_VECTOR_VERSION || row.sourceHash !== artVectorFingerprint(row.raw, modelId)) result.push({ cardId: row.cardId, raw: row.raw });
    if (result.length >= limit) break;
  }
  return result;
}

export function saveArtVectors(db: Database.Database, cardId: string, modelId: string, raw: string, vectors: Partial<Record<ArtVectorLayer, Float32Array>>): boolean {
  ensureArtVectorSchema(db);
  return db.transaction(() => {
    const current = db.prepare('SELECT version, description_json AS raw FROM card_art_analysis WHERE card_id = ?').get(cardId) as { version: number; raw: string | null } | undefined;
    if (current?.version !== ART_ANALYSIS_VERSION || current.raw !== raw) return false;
    const texts = artVectorTexts(raw);
    let dimensions = 0;
    for (const layer of ART_VECTOR_LAYERS) {
      const v = vectors[layer];
      if (!texts[layer]) { if (v) throw new Error('Unexpected art vector'); continue; }
      if (!v?.length || !v.every(Number.isFinite) || !v.some(n => n !== 0)) throw new Error('Missing or invalid art vector');
      if (dimensions && v.length !== dimensions) throw new Error('Art vector dimensions do not match');
      dimensions = v.length;
    }
    db.prepare('DELETE FROM card_art_vectors WHERE card_id = ? AND model_id = ?').run(cardId, modelId);
    const insert = db.prepare('INSERT INTO card_art_vectors (card_id, model_id, layer, vector) VALUES (?, ?, ?, ?)');
    const cache = db.prepare('INSERT OR IGNORE INTO card_art_vector_text_cache (model_id, text_hash, vector) VALUES (?, ?, ?)');
    for (const layer of ART_VECTOR_LAYERS) {
      const v = vectors[layer];
      if (v) {
        const blob = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
        insert.run(cardId, modelId, layer, blob);
        if (texts[layer]) cache.run(modelId, textFingerprint(texts[layer]), blob);
      }
    }
    db.prepare(`INSERT INTO card_art_vector_meta (card_id, model_id, version, source_hash) VALUES (?, ?, ?, ?)
      ON CONFLICT(card_id, model_id) DO UPDATE SET version=excluded.version, source_hash=excluded.source_hash`)
      .run(cardId, modelId, ART_VECTOR_VERSION, artVectorFingerprint(raw, modelId));
    return true;
  })();
}

export function loadArtVectors(db: Database.Database, modelId: string): Map<string, Partial<Record<ArtVectorLayer, Float32Array>>> {
  ensureArtVectorSchema(db);
  const result = new Map<string, Partial<Record<ArtVectorLayer, Float32Array>>>();
  const rows = db.prepare(`SELECT v.card_id, v.layer, v.vector, a.description_json, m.source_hash FROM card_art_vectors v
    JOIN card_art_vector_meta m ON m.card_id=v.card_id AND m.model_id=v.model_id
    JOIN card_art_analysis a ON a.card_id=v.card_id
    WHERE v.model_id=? AND m.version=? AND a.version=? AND a.description_json IS NOT NULL`)
    .iterate(modelId, ART_VECTOR_VERSION, ART_ANALYSIS_VERSION) as Iterable<{ card_id: string; layer: ArtVectorLayer; vector: Buffer; description_json: string; source_hash: string }>;
  const hashes = new Map<string, string>();
  for (const row of rows) {
    if (!ART_VECTOR_LAYERS.includes(row.layer)) continue;
    let hash = hashes.get(row.card_id);
    if (!hash) { hash = artVectorFingerprint(row.description_json, modelId); hashes.set(row.card_id, hash); }
    if (hash !== row.source_hash || row.vector.byteLength % 4) continue;
    const buffer = Buffer.from(row.vector);
    const vector = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    const entry = result.get(row.card_id) ?? {};
    entry[row.layer] = vector;
    result.set(row.card_id, entry);
  }
  return result;
}

/** Avoid favouring cards processed earlier during a partial backfill. */
export function loadReadyArtVectors(db: Database.Database, modelId: string): Map<string, Partial<Record<ArtVectorLayer, Float32Array>>> {
  const progress = countArtVectorProgress(db, modelId);
  const cards = (db.prepare("SELECT COUNT(*) AS n FROM cards WHERE type='image' AND is_deleted=0").get() as { n: number }).n;
  if (!progress.total || progress.total !== cards || progress.indexed !== progress.total) return new Map();
  return loadArtVectors(db, modelId);
}

export function specializedLayers(query: string): ArtVectorLayer[] {
  const q = query.toLowerCase().replace(/ё/g, 'е');
  if (/(?:^|\s)(?:не|без|no|not|without)(?:\s|$)/.test(q)) return [];
  const layers: ArtVectorLayer[] = [];
  if (/стил|техник|аниме|манга|иллюстрац|живопис|скетч|наброс|рисунок|штрих|карандаш|тушь|акварел|график|концепт|рендер|anime|manga|sketch|drawing|illustration|painting|line art|watercol|style|concept art|render/.test(q)) layers.push('style');
  if (/ракурс|композиц|кадр|перспектив|план|профил|симметр|сверху|снизу|спереди|сзади|composition|angle|framing|shot|profile|perspective|symmetr|overhead/.test(q)) layers.push('composition');
  if (/свет|тени|освещ|цвет|палитр|тон|контраст|монохром|черно.бел|light|shadow|color|colour|palette|contrast|monochrom/.test(q)) layers.push('light_color');
  if (/человек|персонаж|девушк|женщин|мужчин|кошка|кот[ауы]?|собак|дерев|здани|автомобил|лошад|person|character|woman|man|\bcat\b|\bdog\b|trees?|buildings?|horse/.test(q)) layers.push('subject');
  return layers;
}

export function countArtVectorProgress(db: Database.Database, modelId: string): { indexed: number; total: number } {
  // The renderer requests status before the first analysis job on a new library.
  ensureArtAnalysisSchema(db);
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM cards c JOIN card_art_analysis a ON a.card_id = c.id
    WHERE c.type='image' AND c.is_deleted=0 AND a.version=? AND a.description_json IS NOT NULL`).get(ART_ANALYSIS_VERSION) as { n: number }).n;
  const missing = listArtVectorCandidates(db, modelId, Math.max(total, 1)).length;
  return { indexed: total - missing, total };
}

/** A bounded correction keeps older, incomplete indexes usable. */
export function artVectorCorrection(query: Float32Array, vectors: Partial<Record<ArtVectorLayer, Float32Array>> | undefined, layers: ArtVectorLayer[], baseline: number): number {
  if (!vectors || !layers.length) return 0;
  const scores = layers.flatMap(layer => {
    const vector = vectors[layer];
    return vector && vector.length === query.length ? [cosineSimilarity(query, vector)] : [];
  });
  if (!scores.length) return 0;
  const average = scores.reduce((a, b) => a + b, 0) / scores.length;
  return Math.max(ART_VECTOR_RANK_MIN, Math.min(ART_VECTOR_RANK_MAX, (average - baseline) * ART_VECTOR_RANK_SCALE));
}
