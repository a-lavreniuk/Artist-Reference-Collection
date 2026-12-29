import type { AiSearchResult } from './types';

export function rerankRequest(query: string, url: string) {
  return {
    messages: [
      {
        role: 'system',
        content: 'Judge whether the Document meets the requirements based on the Query and the Instruct provided. Note that the answer can only be "yes" or "no".'
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '<Instruct>: Given a search query, retrieve relevant candidates that answer the query.\n<Query>:' + query.trim() + '\n<Document>:' },
          { type: 'image_url', image_url: { url } }
        ]
      }
    ],
    temperature: 1,
    top_k: 0,
    top_p: 1,
    min_p: 0,
    max_tokens: 1,
    logprobs: true,
    // Equal bias keeps the yes/no logit difference intact while retaining both
    // tokens in llama.cpp sampling output. IDs verified on the pinned Qwen GGUF.
    logit_bias: { 9693: 60, 2152: 60 },
    post_sampling_probs: true,
    top_logprobs: 20
  };
}

export function relevance(probs: Array<{ token: string; prob: number }>): number {
  const yes = probs.find(p => p.token === 'yes')?.prob;
  const no = probs.find(p => p.token === 'no')?.prob;
  if (yes == null || no == null || !Number.isFinite(yes + no) || yes + no <= 0) {
    throw new Error('Reranker: нет оценок yes/no');
  }
  return yes / (yes + no);
}

export async function rerankHead(
  hits: AiSearchResult[],
  evaluate: (cardId: string) => Promise<number>,
  limit = 30
): Promise<AiSearchResult[]> {
  if (hits.length < 2) return hits;
  const head: Array<{ hit: AiSearchResult; relevance: number }> = [];
  for (const hit of hits.slice(0, limit)) {
    head.push({ hit, relevance: await evaluate(hit.cardId) });
  }
  // Preserve the original similarity score displayed by the gallery.
  // Bound the judge's influence so a near tie retains label and rating evidence.
  const combined = (item: typeof head[number]) => item.hit.score + 0.16 * item.relevance;
  head.sort((a, b) => combined(b) - combined(a));
  return [...head.map(item => item.hit), ...hits.slice(limit)];
}
