import type { AiProviderName } from './ai-provider';
import type { EmbeddingProviderId } from '../embedding/providers/embedding-provider';

/**
 * What a provider charges per call, used to meter AI that runs on the platform's own keys.
 *
 * Prices are USD per one million tokens. Because one micro-dollar is 1e-6 USD, a call costs exactly
 * `inputTokens * input + outputTokens * output` micro-dollars, so the arithmetic stays in integers.
 *
 * Checked against the providers' own pricing pages on 2026-12-01 (standard, non-batch, non-cached):
 *   Anthropic  https://platform.claude.com/docs/en/about-claude/pricing  (Claude Haiku 5.5: $0.10 / $0.50 per
 *              MTok for prompts up to 100,000 tokens, $0.50 / $2.50 above that)
 *   OpenAI     https://developers.openai.com/api/docs/pricing  (gpt-4o-mini $0.15 / $0.60)
 *   Google     https://aistudio.google.com/docs/pricing  (Gemini 2.5 Flash $0.30 / $2.50, output including
 *              thinking tokens; from 2026-12-01 requests to it are billed as Gemini 3.5 Flash-Lite at $0.30 / $2.50)
 * None of those pages carries a date, so re-check them and bump `AI_PRICE_VERSION` when a price changes (it is
 * stored on each event, so old events keep the price they were billed at). A model that is not in the table
 * is never billed and never served on a platform key: platform mode fails closed.
 *
 * 2026-12-14: embedding prices added (EMBEDDING_PRICES below).
 */
export const AI_PRICE_VERSION = '2026-12-14';

export interface ModelPrice {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
  /** Higher rates for a request whose prompt is longer than `abovePromptTokens`. */
  longPrompt?: { abovePromptTokens: number; input: number; output: number };
  /**
   * The rate the provider publishes, when `input` deliberately sits above it (fees we pay on top, such as
   * OpenRouter's credit-purchase fee). Only documentation and the margin test read it.
   */
  listedInput?: number;
}

export const AI_PRICES: Record<AiProviderName, Record<string, ModelPrice>> = {
  openai: {
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
  },
  gemini: {
    'gemini-2.5-flash': { input: 0.3, output: 2.5 },
    'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  },
  claude: {
    'claude-haiku-5-5': {
      input: 0.1,
      output: 0.5,
      longPrompt: { abovePromptTokens: 100_000, input: 0.5, output: 2.5 },
    },
  },
};

/**
 * Embedding prices, USD per 1M input tokens (embeddings have no output tokens).
 *
 * OpenAI direct: https://developers.openai.com/api/docs/pricing (text-embedding-3-small $0.02, -large $0.13).
 *
 * OpenRouter (checked 2026-12-14): https://openrouter.ai/openai/text-embedding-3-small and
 * https://openrouter.ai/api/v1/embeddings/models list openai/text-embedding-3-small at $0.02 / 1M from OpenAI
 * and Azure, and $0.022 / 1M from Azure in the EU. OpenRouter passes inference through without markup but
 * charges a fee when credits are bought: 5.5% by card on the standard plan (minimum $0.80), 8% on the business
 * plan (https://openrouter.ai/docs/faq, https://openrouter.ai/pricing). So our true cost per token can be up to
 * $0.022 x 1.08. The stored cost basis is the highest listed rate plus 10% (0.022 x 1.10 = $0.0242), which
 * covers the business-plan fee and leaves room for card currency conversion; with the default markup of 2 a
 * team pays at least twice what the call really cost us. Buy OpenRouter credits in large top-ups: the $0.80
 * minimum fee on a $5 top-up would be 16%.
 */
export const EMBEDDING_PRICES: Partial<Record<EmbeddingProviderId, Record<string, ModelPrice>>> = {
  openai: {
    'text-embedding-3-small': { input: 0.02, output: 0, listedInput: 0.02 },
    'text-embedding-3-large': { input: 0.13, output: 0, listedInput: 0.13 },
  },
  openrouter: {
    'openai/text-embedding-3-small': { input: 0.0242, output: 0, listedInput: 0.022 },
  },
};

/** Price of an embedding model, or null when it is not sold on the platform key (fail closed). */
export function embeddingPriceFor(provider: EmbeddingProviderId, model: string): ModelPrice | null {
  return EMBEDDING_PRICES[provider]?.[model] ?? null;
}

export function priceFor(provider: AiProviderName, model: string): ModelPrice | null {
  return AI_PRICES[provider]?.[model] ?? null;
}

/** The provider's price for one call, in micro-dollars (rounded up, so a call never costs 0 once priced). */
export function costMicros(price: ModelPrice, inputTokens: number, outputTokens: number): bigint {
  const long = price.longPrompt && inputTokens > price.longPrompt.abovePromptTokens ? price.longPrompt : null;
  const inRate = long ? long.input : price.input;
  const outRate = long ? long.output : price.output;
  const raw = Math.max(0, inputTokens) * inRate + Math.max(0, outputTokens) * outRate;
  return BigInt(Math.ceil(raw));
}

/** What the project is billed: provider cost times the markup (3 decimals), rounded up to a micro-dollar. */
export function billedMicros(cost: bigint, markup: number): bigint {
  const thousandths = BigInt(Math.round(markup * 1000));
  return (cost * thousandths + 999n) / 1000n;
}
