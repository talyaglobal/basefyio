import {
  EmbedCallOptions,
  EmbedResult,
  EmbeddingProvider,
  EmbeddingProviderError,
  MAX_INPUT_CHARS,
} from './embedding-provider';
import { postJson } from './provider-http';

export const GOOGLE_DEFAULT_MODEL = 'gemini-embedding-001';
export const GOOGLE_DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta';
/**
 * gemini-embedding-001 returns 3072 values by default, wider than the 1536
 * vector stores; it supports a smaller `outputDimensionality`, so 1536 is
 * requested unless the operator sets another width.
 */
export const GOOGLE_DEFAULT_DIMENSIONS = 1536;

/** Texts per `batchEmbedContents` request (API limit is 100). */
const MAX_BATCH = 100;

interface GoogleBatchResponse {
  embeddings?: Array<{ values?: number[] }>;
}

/**
 * Google Gemini embeddings (Generative Language API, `batchEmbedContents`).
 * The key travels in the `x-goog-api-key` header, never in the URL. Queries and
 * documents use different task types. The API reports no token usage.
 */
export class GoogleEmbeddingProvider implements EmbeddingProvider {
  readonly id = 'google' as const;
  readonly endpoint: string;

  constructor(
    readonly model: string,
    private readonly apiKey: string,
    baseUrl?: string | null,
    private readonly dimensions?: number | null,
  ) {
    this.endpoint = (baseUrl || GOOGLE_DEFAULT_ENDPOINT).replace(/\/+$/, '');
  }

  async embed(texts: string[], opts?: EmbedCallOptions): Promise<EmbedResult> {
    const taskType = opts?.intent === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';
    const outputDimensionality = this.dimensions || GOOGLE_DEFAULT_DIMENSIONS;
    const vectors: number[][] = [];

    for (let i = 0; i < texts.length; i += MAX_BATCH) {
      const slice = texts.slice(i, i + MAX_BATCH).map((t) => t.slice(0, MAX_INPUT_CHARS));
      const { body } = await postJson<GoogleBatchResponse>(
        'google',
        `${this.endpoint}/models/${this.model}:batchEmbedContents`,
        {
          requests: slice.map((text) => ({
            model: `models/${this.model}`,
            content: { parts: [{ text }] },
            taskType,
            outputDimensionality,
          })),
        },
        { 'x-goog-api-key': this.apiKey },
        opts?.signal,
      );

      const rows = body.embeddings;
      if (
        !Array.isArray(rows) ||
        rows.length !== slice.length ||
        rows.some((r) => !Array.isArray(r.values) || r.values.length === 0)
      ) {
        throw new EmbeddingProviderError(
          'google',
          200,
          'unknown',
          `google returned ${rows?.length ?? 0} vector(s) for ${slice.length} input(s)`,
        );
      }
      for (const r of rows) vectors.push(r.values as number[]);
    }

    return { vectors, tokenCount: null, model: this.model, dimensions: vectors[0]?.length ?? 0 };
  }
}
