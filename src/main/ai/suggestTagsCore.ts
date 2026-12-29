import { tagAliases, tagKey } from './tagAliases';

export type SuggestTagsMatch = {
  tagId: string;
  name: string;
  score: number;
  via: 'exact' | 'embedding' | 'created' | 'wd';
};

export type AutoTagVolumeParams = {
  maxCandidates: number;
  minSimilarity: number;
  promptCount: number;
};

export type SuggestTagCatalogEntry = {
  id: string;
  name: string;
  /** Описание метки из настроек (короткое или длинное — одно поле в ARC). */
  description?: string;
};

export function normalizeTagCandidate(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Тексты для сопоставления: название, короткое описание (первое предложение),
 * полное описание, комбинация «название + описание».
 */
export function tagMatchTexts(tag: SuggestTagCatalogEntry): string[] {
  const name = tag.name.trim();
  const texts: string[] = [];
  const seen = new Set<string>();

  const push = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = normalizeTagCandidate(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    texts.push(trimmed);
  };

  push(name);

  for (const alias of safeAutoTagAliases(tag.description)) push(alias);

  return texts;
}

/** Prose and comma-separated descriptions can describe a broader concept, not a synonym. */
export function safeAutoTagAliases(description?: string): string[] {
  const text = description?.trim() ?? '';
  if (!text || /[,;.!?…\n]/u.test(text)) return [];
  return tagAliases(text);
}

/** Префиксы «категория:», которые JoyCaption иногда подставляет вместо плоских меток. */
const AUTO_TAG_CATEGORY_PREFIXES = new Set([
  'жанр',
  'композиция',
  'персонаж',
  'стиль',
  'объект',
  'настроение',
  'ракурс',
  'техника',
  'genre',
  'composition',
  'character',
  'style',
  'mood',
  'subject',
  'medium'
]);

/** Убирает «категория: значение» → «значение» для известных префиксов автотега. */
export function stripCategoryPrefixFromTagCandidate(value: string): string {
  const colonIdx = value.indexOf(':');
  if (colonIdx <= 0) return value.trim();
  const prefix = value.slice(0, colonIdx).trim().toLowerCase();
  const rest = value.slice(colonIdx + 1).trim();
  if (!rest || !AUTO_TAG_CATEGORY_PREFIXES.has(prefix)) return value.trim();
  return rest;
}

/** Разбор ответа JoyCaption в список кандидатов-меток. */
export function parseTagCandidates(raw: string): string[] {
  const text = raw.replace(/\r/g, '\n').trim();
  if (!text) return [];

  const parts = text
    .split(/[\n,;•·|]+|(?:\s[-–—]\s)/)
    .map((p) =>
      stripCategoryPrefixFromTagCandidate(
        p
          .replace(/^\s*[\d]+[.)]\s*/, '')
          .replace(/^[-*•]\s*/, '')
          .replace(/^["«]|["»]$/g, '')
          .trim()
      )
    )
    .filter(Boolean);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    if (part.length < 2 || part.length > 64) continue;
    if (/[.!?]$/.test(part) && part.split(/\s+/).length > 4) continue;
    const key = normalizeTagCandidate(part);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(part.trim());
  }
  return out;
}

// Calibrated on paired ARC predictions. Compare distinct tags, including runners-up below threshold.
export function acceptsTagMatch(best: number, runnerUp: number, threshold: number): boolean {
  return best >= threshold && best - runnerUp >= 0.005;
}

export function volumeParamsForAutoTag(volume: number, precision = 50): AutoTagVolumeParams {
  const maxCandidates = volume <= 33 ? 5 : volume <= 66 ? 10 : 16;
  const minSimilarity = (86 + Math.max(0, Math.min(100, precision)) * 0.14) / 100;
  return { maxCandidates, minSimilarity, promptCount: maxCandidates };
}

/** Позиции кадров для автотега видео (мс). До 3 кадров. */
export function videoFrameOffsetsMs(durationMs: number | null): number[] {
  if (durationMs == null || !Number.isFinite(durationMs) || durationMs <= 0) {
    return [0, 3000, 10000];
  }
  if (durationMs < 1500) return [0];
  if (durationMs < 6000) return [0, Math.floor(durationMs / 2)];
  const a = Math.floor(durationMs * 0.15);
  const b = Math.floor(durationMs * 0.5);
  const c = Math.floor(durationMs * 0.85);
  return [...new Set([a, b, c])].sort((x, y) => x - y);
}

export { buildAutoTagPrompt } from './structuredTags';

export { AUTO_CREATED_CATEGORY_NAME } from '../shared/autoCreatedTagsCategory';

export function matchCandidatesExact(
  candidates: string[],
  tags: SuggestTagCatalogEntry[],
  options: { nameOnly?: boolean; alternateNames?: Map<string, string[]>; onMatch?: (tagId: string, candidate: string) => void } = {}
): { matched: SuggestTagsMatch[]; unmatched: string[]; ambiguous: string[] } {
  const names = new Map<string, SuggestTagCatalogEntry | null>();
  const aliases = new Map<string, SuggestTagCatalogEntry | null>();
  const unsafeAliases = new Set<string>();
  function register(index: typeof names, key: string, tag: SuggestTagCatalogEntry) {
    // Ambiguous translations must not be resolved by alphabetical order.
    if (index.has(key) && index.get(key)?.id !== tag.id) index.set(key, null);
    else index.set(key, tag);
  }
  for (const tag of tags) {
    register(names, tagKey(tag.name), tag);
    if (!options.nameOnly) {
      const safe = safeAutoTagAliases(tag.description);
      for (const alias of safe) register(aliases, alias, tag);
      for (const alias of tagAliases(tag.description)) if (!safe.includes(alias)) unsafeAliases.add(alias);
    }
  }

  const matched: SuggestTagsMatch[] = [];
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  const usedIds = new Set<string>();
  // Broad descriptions of people are not sufficient evidence for a specific
  // catalog concept. An actual catalog name still takes precedence below.
  const broadPeopleAliases = new Set(['две женщины', 'два мужчины', 'двое мужчин', 'two women', 'two men']);
  for (const candidate of candidates) {
    const keys = [candidate, ...(options.alternateNames?.get(candidate) ?? [])].map(tagKey);
    const named = keys.map(key => names.get(key)).find(Boolean);
    if (!named && (keys.some(key => broadPeopleAliases.has(key) || unsafeAliases.has(key)) || keys.some(key => names.has(key) && names.get(key) === null || aliases.has(key) && aliases.get(key) === null))) {
      ambiguous.push(candidate);
      continue;
    }
    const hit = named ?? keys.map(key => aliases.get(key)).find(Boolean);
    if (!hit) {
      unmatched.push(candidate);
    } else if (!usedIds.has(hit.id)) {
      usedIds.add(hit.id);
      matched.push({ tagId: hit.id, name: hit.name, score: named ? 1 : 0.95, via: 'exact' });
      options.onMatch?.(hit.id, candidate);
    }
  }
  return { matched, unmatched, ambiguous };
}
