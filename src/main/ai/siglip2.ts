import type { PretrainedOptions } from '@xenova/transformers';

function pooledVector(output: { data: unknown }): number[] {
  const values = output.data;
  if (!(values instanceof Float32Array) || values.length !== 768) {
    throw new Error('SigLIP 2: неверная размерность вектора');
  }
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || !norm) throw new Error('SigLIP 2: некорректный вектор');
  return Array.from(values, value => value / norm);
}

export async function createSiglipEncoders(hfId: string, options: PretrainedOptions) {
  const { GemmaTokenizer, SiglipTextModel, SiglipVisionModel, AutoProcessor, RawImage } =
    await import('@xenova/transformers');

  // This export stores BPE pairs as arrays. Transformers.js 2 expects space-separated strings.
  class SiglipTokenizer extends GemmaTokenizer {
    constructor(json: { model: { merges: (string | string[])[] } }, config: object) {
      json.model.merges = json.model.merges.map(pair => Array.isArray(pair) ? pair.join(' ') : pair);
      super(json, config);
    }
  }

  const tokenizer = await SiglipTokenizer.from_pretrained(hfId, { ...options });
  const processor = await AutoProcessor.from_pretrained(hfId, { ...options });
  const vision = await SiglipVisionModel.from_pretrained(hfId, { ...options });
  const text = await SiglipTextModel.from_pretrained(hfId, { ...options });

  return {
    async embedImage(file: string) {
      const image = await RawImage.read(file);
      const inputs = await processor(image.rgb());
      return pooledVector((await vision(inputs)).pooler_output);
    },
    async embedText(query: string) {
      const { input_ids } = tokenizer(query.trim().toLowerCase(), {
        padding: 'max_length', max_length: 64, truncation: true
      });
      return pooledVector((await text({ input_ids })).pooler_output);
    }
  };
}
