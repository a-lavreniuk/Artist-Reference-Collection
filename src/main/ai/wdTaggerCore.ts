export function selectWdGeneralTags(
  tags: Array<{ name: string; category: number }>,
  values: Float32Array,
  threshold: number
): Array<{ name: string; score: number }> {
  if (tags.length !== values.length) throw new Error('Размер словаря WD Tagger не соответствует модели.');
  return tags.flatMap((tag, i) => tag.category === 0 && Number.isFinite(values[i]) && values[i] >= threshold
    ? [{ name: tag.name.replace(/_/g, ' '), score: values[i] }] : [])
    .sort((a, b) => b.score - a.score);
}
import { matchCandidatesExact, type SuggestTagCatalogEntry, type SuggestTagsMatch } from './suggestTagsCore';


/** Match only unambiguous catalog entries; a missing WD label is never created. */
export function matchWdCatalog(
  predictions: Array<{ name: string; score: number }>,
  tags: SuggestTagCatalogEntry[],
  usedIds: Set<string>
): SuggestTagsMatch[] {
  const matches: SuggestTagsMatch[] = [];
  const sorted = [...predictions].sort((a, b) => b.score - a.score);
  const scores = new Map<string, number>();
  for (const prediction of sorted) if (!scores.has(prediction.name)) scores.set(prediction.name, prediction.score);
  const byTag = new Map<string, number>();
  const result = matchCandidatesExact(sorted.map(prediction => prediction.name), tags, {
    onMatch: (tagId, candidate) => byTag.set(tagId, scores.get(candidate) ?? 0)
  });
  for (const match of result.matched) {
    if (usedIds.has(match.tagId)) continue;
    usedIds.add(match.tagId);
    matches.push({ ...match, score: byTag.get(match.tagId) ?? 0, via: 'wd' });
  }
  return matches;
}
