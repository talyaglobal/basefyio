import type { AiProviderName } from './ai-provider';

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
 */
export const AI_PRICE_VERSION = '2026-12-01';

export interface ModelPrice {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
  /** Higher rates for a request whose prompt is longer than `abovePromptTokens`. */
  longPrompt?: { abovePromptTokens: number; input: number; output: number };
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
