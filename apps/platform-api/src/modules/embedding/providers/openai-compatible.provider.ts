import {
  EmbedCallOptions,
  EmbedResult,
  EmbeddingProvider,
  EmbeddingProviderError,
  EmbeddingProviderId,
  MAX_INPUT_CHARS,
} from './embedding-provider';
import { postJson } from './provider-http';

export const OPENROUTER_DEFAULT_MODEL = 'openai/text-embedding-3-small';
export const OPENROUTER_DEFAULT_ENDPOINT = 'https://openrouter.ai/api/v1';
export const MISTRAL_DEFAULT_MODEL = 'mistral-embed';
export const MISTRAL_DEFAULT_ENDPOINT = 'https://api.mistral.ai/v1';

/** Texts per `/embeddings` request. */
const MAX_BATCH = 64;

interface OpenAiShapedResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
  usage?: { total_tokens?: number; prompt_tokens?: number };
}

/**
 * Plain-fetch adapter for services that speak the OpenAI `/embeddings`
 * dialect (OpenRouter, Mistral): `POST {endpoint}/embeddings` with a Bearer
 * key, `data[].embedding` in the answer.
 */
export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly endpoint: string;

  constructor(
    readonly id: Extract<EmbeddingProviderId, 'openrouter' | 'mistral'>,
    readonly model: string,
    private readonly apiKey: string,
    baseUrl: string,
    private readonly dimensions?: number | null,
    private readonly extraHeaders: Record<string, string> = {},
  ) {
    this.endpoint = baseUrl.replace(/\/+$/, '');
  }

  async embed(texts: string[], opts?: EmbedCallOptions): Promise<EmbedResult> {
    const vectors: number[][] = [];
    let tokens = 0;
    let sawTokens = false;

    for (let i = 0; i < texts.length; i += MAX_BATCH) {
      const slice = texts.slice(i, i + MAX_BATCH).map((t) => t.slice(0, MAX_INPUT_CHARS));
      const { body } = await postJson<OpenAiShapedResponse>(
        this.id,
        `${this.endpoint}/embeddings`,
        {
          model: this.model,
          input: slice,
          encoding_format: 'float',
          ...(this.dimensions ? { dimensions: this.dimensions } : {}),
        },
        { Authorization: `Bearer ${this.apiKey}`, ...this.extraHeaders },
        opts?.signal,
      );

      const rows = body.data;
      if (!Array.isArray(rows) || rows.length !== slice.length || rows.some((r) => !Array.isArray(r.embedding))) {
        throw new EmbeddingProviderError(
          this.id,
          200,
          'unknown',
          `${this.id} returned ${rows?.length ?? 0} vector(s) for ${slice.length} input(s)`,
        );
      }
      const ordered = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      for (const r of ordered) vectors.push(r.embedding as number[]);
      const used = body.usage?.total_tokens ?? body.usage?.prompt_tokens;
      if (typeof used === 'number') {
        tokens += used;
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
