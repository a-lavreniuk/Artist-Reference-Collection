export function tagKey(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е').trim().replace(/\s+/g, ' ');
}

/** Short standalone translations and synonyms, never individual words inside prose. */
export function tagAliases(description?: string | null): string[] {
  if (!description) return [];
  return description.split(/[.;!?\n]+/u)
    .filter(sentence => sentence.trim().split(/\s+/).length <= 8)
    .flatMap(sentence => sentence.split(','))
    .map(tagKey)
    .filter(alias => alias.length >= 2 && alias.length <= 64 && alias.split(' ').length <= 3);
}
