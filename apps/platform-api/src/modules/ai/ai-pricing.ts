import type { AiProviderName } from './ai-provider';

/**
 * What a provider charges per call, used to meter AI that runs on the platform's own keys.
 *
 * Prices are USD per one million tokens. Because one micro-dollar is 1e-6 USD, a call costs exactly
 * `inputTokens * input + outputTokens * output` micro-dollars, so the arithmetic stays in integers.
 *
 * THESE NUMBERS ARE NOT VERIFIED. They are the public list prices known when this table was written
 * and every provider changes them. The owner confirms them against the provider price pages before
 * AI_PLATFORM_METERING_ENABLED is switched on, and bumps `AI_PRICE_VERSION` when they change (it is
 * stored on each event, so old events keep the price they were billed at). A model that is not in
 * the table is never billed and never served on a platform key: platform mode fails closed.
 */
export const AI_PRICE_VERSION = '2026-12-01-unverified';

export interface ModelPrice {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
}

export const AI_PRICES: Record<AiProviderName, Record<string, ModelPrice>> = {
  openai: {
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
  },
  gemini: {
    'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  },
  // No Claude price is listed on purpose: add it from the provider's price page, then it is served.
  claude: {},
};

export function priceFor(provider: AiProviderName, model: string): ModelPrice | null {
  return AI_PRICES[provider]?.[model] ?? null;
}

/** The provider's price for one call, in micro-dollars (rounded up, so a call never costs 0 once priced). */
export function costMicros(price: ModelPrice, inputTokens: number, outputTokens: number): bigint {
  const raw = Math.max(0, inputTokens) * price.input + Math.max(0, outputTokens) * price.output;
  return BigInt(Math.ceil(raw));
}

/** What the project is billed: provider cost times the markup (3 decimals), rounded up to a micro-dollar. */
export function billedMicros(cost: bigint, markup: number): bigint {
  const thousandths = BigInt(Math.round(markup * 1000));
  return (cost * thousandths + 999n) / 1000n;
}
