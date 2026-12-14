import {
  EmbedCallOptions,
  EmbedResult,
  EmbeddingProvider,
  EmbeddingProviderError,
  MAX_INPUT_CHARS,
} from './embedding-provider';
import { postJson } from './provider-http';

export const VOYAGE_DEFAULT_MODEL = 'voyage-3.5';
export const VOYAGE_DEFAULT_ENDPOINT = 'https://api.voyageai.com/v1';

/** Texts per `/embeddings` request (API limit is 128). */
const MAX_BATCH = 128;

interface VoyageResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
  usage?: { total_tokens?: number };
}

/**
 * Voyage AI embeddings. Queries and documents are embedded with different
 * `input_type`s. `output_dimension` is sent only when configured (supported by
 * the voyage-3.5 / voyage-3-large families).
 */
export class VoyageEmbeddingProvider implements EmbeddingProvider {
  readonly id = 'voyage' as const;
  readonly endpoint: string;

  constructor(
    readonly model: string,
    private readonly apiKey: string,
    baseUrl?: string | null,
    private readonly dimensions?: number | null,
  ) {
    this.endpoint = (baseUrl || VOYAGE_DEFAULT_ENDPOINT).replace(/\/+$/, '');
  }

  async embed(texts: string[], opts?: EmbedCallOptions): Promise<EmbedResult> {
    const inputType = opts?.intent === 'query' ? 'query' : 'document';
    const vectors: number[][] = [];
    let tokens = 0;
    let sawTokens = false;

    for (let i = 0; i < texts.length; i += MAX_BATCH) {
      const slice = texts.slice(i, i + MAX_BATCH).map((t) => t.slice(0, MAX_INPUT_CHARS));
      const { body } = await postJson<VoyageResponse>(
        'voyage',
        `${this.endpoint}/embeddings`,
        {
          model: this.model,
          input: slice,
          input_type: inputType,
          ...(this.dimensions ? { output_dimension: this.dimensions } : {}),
        },
        { Authorization: `Bearer ${this.apiKey}` },
        opts?.signal,
      );

      const rows = body.data;
      if (!Array.isArray(rows) || rows.length !== slice.length || rows.some((r) => !Array.isArray(r.embedding))) {
        throw new EmbeddingProviderError(
          'voyage',
          200,
          'unknown',
          `voyage returned ${rows?.length ?? 0} vector(s) for ${slice.length} input(s)`,
        );
      }
      const ordered = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      for (const r of ordered) vectors.push(r.embedding as number[]);
      if (typeof body.usage?.total_tokens === 'number') {
        tokens += body.usage.total_tokens;
        sawTokens = true;
      }
    }

    return {
      vectors,
      tokenCount: sawTokens ? tokens : null,
      model: this.model,
      dimensions: vectors[0]?.length ?? 0,
    };
  }
}
