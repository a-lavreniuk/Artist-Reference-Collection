import { evidenceBoost, queryConcepts } from './queryConcepts';
import { HYBRID_FUSION_WEIGHTS } from './hybridConstants';
import { computeCaptionTextBoost, computeTagsBoost } from './tagsBoost';

const profiles = {
  general: HYBRID_FUSION_WEIGHTS,
  palette: { visual: 0.85, caption: 0.15, tagsBoostMax: 0.06, captionTextBoostMax: 0.04 },
  visual: { visual: 0.65, caption: 0.35, tagsBoostMax: 0.09, captionTextBoostMax: 0.04 },
  scene: { visual: 0.45, caption: 0.55, tagsBoostMax: 0.08, captionTextBoostMax: 0.16 },
  lettering: { visual: 0.15, caption: 0.85, tagsBoostMax: 0.04, captionTextBoostMax: 0.35 }
};

type Intent = keyof typeof profiles;

const lettering = /^(?:надпис|текст$|текстом|вывеск|субтитр|написан|шрифт|text$|lettering$|inscription|subtitle|reads$|written$|ocr$)/;
const palette = /^(?:палитр|монохром|двухцвет|градиент|оттенк|оттенок|гамм|palette|monochrom|gradient|duotone)/;
const color = /^(?:красн|оранжев|желт|зелен|голуб|син(?:и|я|е|ю)|фиолетов|черн|бел(?:ы|а|о|у)|розов|сер(?:ы|о|а)|red$|orange$|yellow$|green$|blue$|purple$|black$|white$|pink$|gr[ae]y$)/;
const visual = /^(?:контров|освещ|свет$|светом|светотен|тени$|силуэт|композиц|ракурс|симметр|перспектив|макро|крупны|акварел|импрессионизм|минимализм|стил[ьяею]|light(?:ing)?$|backlit|backlight|silhouette|composition|symmetr|perspective|macro$|closeup|watercolou?r|impressionis|style$)/;
const scene = /^(?:держит|стоит|сидит|лежит|бежит|смотрит|между|позади|перед$|слева|справа|спиной|holding|holds$|standing|sitting|running|looking|between$|behind$|beside$)/;

export function queryRanking(query: string) {
  const lower = query.trim().toLowerCase().replace(/ё/g, 'е');
  const words = lower.match(/[\p{L}\p{N}]+/gu) ?? [];
  const literal = query.match(/[«“"]([^»”"]+)[»”"]/)?.[1]?.trim();
  const has = (pattern: RegExp) => words.some(word => pattern.test(word));
  const concepts = literal || has(lettering) ? [] : queryConcepts(query);
  const english = /[а-я]/.test(lower) ? concepts.map(c => c.en).join(', ') : '';
  const isVisual = concepts.some(c => c.framing) || has(visual) || /close[- ]up|low angle|high angle|вид (сверху|снизу)/.test(lower);
  const isPalette = has(palette) || (words.length > 0 && words.every(w => color.test(w) || w === 'и' || w === 'and'));
  let intent: Intent = 'general';
  if (literal || has(lettering)) intent = 'lettering';
  else if (has(scene)) intent = isVisual || isPalette ? 'general' : 'scene';
  else if (isPalette) intent = 'palette';
  else if (isVisual) intent = 'visual';

  const terms = literal || (intent === 'lettering' ? words.filter(w => !lettering.test(w)).join(' ') : '');
  return { intent, query, concepts, english, terms: terms || query, ...profiles[intent] };
}

export function rankQueryMatch(
  profile: ReturnType<typeof queryRanking>,
  visualScore: number,
  captionScore: number | null,
  tags: string[],
  caption: string,
  art = '',
  fields: string[] = [],
  automatic: string[] = []
): number {
  // Without a caption vector, literal matches carry more of the text signal.
  const literalMax = captionScore === null && profile.intent === 'general' ? 0.24
    : captionScore === null && profile.intent === 'visual' ? 0.09 : profile.captionTextBoostMax;
  const semantic = captionScore == null ? visualScore
    : profile.visual * visualScore + profile.caption * captionScore;
  // Repeated terms across sources count once. Only manual tags can override conflicting AI evidence.
  const catalog = Math.max(
    computeTagsBoost(profile.query, tags, profile.tagsBoostMax),
    computeTagsBoost(profile.query, fields, profile.tagsBoostMax * 0.6),
    computeTagsBoost(profile.query, automatic, profile.tagsBoostMax * 0.25)
  );
  return semantic + evidenceBoost(profile.concepts, caption, tags, art) + catalog
    + computeCaptionTextBoost(profile.terms, caption + ' ' + art, literalMax);
}

// SigLIP 2 text/image cosine has a narrower range than image/image cosine.
// Map it to the shared relevance scale before tag, caption and rating bonuses.
export function siglipTextScore(cosine: number): number {
  return Math.max(-1, Math.min(1, cosine * 3.9));
}

// Image pairs have a much higher baseline. Keep an exact image match at 1.
export function siglipImageScore(cosine: number): number {
  return Math.max(-1, Math.min(1, (cosine - 0.6) / 0.4));
}
