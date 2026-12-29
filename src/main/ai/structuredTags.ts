export const tagFields = [
  'subjects', 'setting', 'lighting', 'composition', 'palette', 'style', 'materials', 'mood'
] as const;

export type TagField = typeof tagFields[number];
export type TagGroups = Record<TagField, string[]>;

export const tagResponseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'image_tags',
    strict: true,
    schema: {
      type: 'object',
      properties: Object.fromEntries(tagFields.map((key) => [
        key, { type: 'array', items: { type: 'string' }, maxItems: 5 }
      ])),
      required: tagFields,
      additionalProperties: false
    }
  }
};

export function buildAutoTagPrompt(limit: number): string {
  return [
    'Опиши видимое на изображении короткими метками на русском языке (1–3 слова).',
    'Верни JSON с массивами строк. subjects — главные объекты и персонажи, setting — окружение,',
    'lighting — освещение, composition — композиция и ракурс, palette — цвета,',
    'style — стиль и техника, materials — материалы, mood — атмосфера.',
    'Сначала укажи самые характерные признаки. Без синонимов, догадок и пояснений.',
    'Если признак не виден, оставь массив пустым. Всего до ' + limit + ' меток.'
  ].join(' ');
}

export function parseTagGroups(raw: string): TagGroups {
  const data = JSON.parse(raw) as Record<string, unknown>;
  const groups = {} as TagGroups;
  for (const key of tagFields) {
    const values = data?.[key];
    if (!Array.isArray(values) || values.length > 5 || values.some(v => typeof v !== 'string')) {
      throw new Error('Некорректный формат меток в поле ' + key);
    }
    groups[key] = values.map(v => v.replace(/_/g, ' ').trim().replace(/\s+/g, ' '))
      .filter(v => v.length >= 2 && v.length <= 64 && v.split(' ').length <= 3 &&
        /[а-яё]/i.test(v) && !/[a-zA-Z,;:{}\[\]<>.!?]/.test(v));
  }
  return groups;
}

/** Give each field and video frame a turn before taking secondary details. */
export function selectTagGroups(frames: TagGroups[], limit: number): TagGroups {
  const result = {} as TagGroups;
  const seen = new Set<string>();
  for (const field of tagFields) result[field] = [];
  for (let i = 0; i < 5; i++) {
    for (const field of tagFields) {
      for (const frame of frames) {
        const tag = frame[field][i];
        if (!tag || seen.has(tag.toLowerCase())) continue;
        result[field].push(tag);
        seen.add(tag.toLowerCase());
        if (seen.size >= limit) return result;
      }
    }
  }
  return result;
}
