import { AiUsageService } from './ai-usage.service';
import {
  AI_PRICES,
  AI_PRICE_VERSION,
  billedMicros,
  costMicros,
  EMBEDDING_PRICES,
  embeddingPriceFor,
  priceFor,
} from './ai-pricing';

function make(env: Record<string, string> = {}, used = 0n, unpaidInvoices = 0) {
  const create = jest.fn(async () => ({}));
  const aggregate = jest.fn(async () => ({ _sum: { billedMicros: used, costMicros: used / 2n }, _count: { _all: 3 } }));
  const count = jest.fn(async () => unpaidInvoices);
  const prisma: any = { aiUsageEvent: { create, aggregate }, aiUsageInvoice: { count } };
  const svc = new AiUsageService({ get: (k: string) => env[k] } as any, prisma);
  jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
  return { svc, create, aggregate, count };
}

describe('ai pricing', () => {
  it('prices a call in whole micro-dollars and rounds up', () => {
    const price = priceFor('openai', 'gpt-4o-mini')!;
    // 1,000 in x 0.15 + 500 out x 0.60 = 150 + 300 micro-dollars
    expect(costMicros(price, 1000, 500)).toBe(450n);
    expect(costMicros(price, 1, 0)).toBe(1n); // 0.15 rounds up, never free
  });

  it('prices Claude Haiku 5.5 by prompt length', () => {
    const price = priceFor('claude', 'claude-haiku-5-5')!;
    expect(costMicros(price, 100_000, 1000)).toBe(10_500n); // 100k x 0.10 + 1k x 0.50
    expect(costMicros(price, 100_001, 1000)).toBe(BigInt(Math.ceil(100_001 * 0.5 + 1000 * 2.5))); // long-prompt rates
  });

  it('applies the markup to the provider cost', () => {
    expect(billedMicros(450n, 2)).toBe(900n);
    expect(billedMicros(1n, 2.5)).toBe(3n); // 2.5 rounds up
  });

  it('knows no price for an unlisted model', () => {
    expect(priceFor('claude', 'claude-sonnet-9')).toBeNull();
    expect(priceFor('openai', 'gpt-unknown')).toBeNull();
  });
});

describe('AiUsageService', () => {
  it('does nothing while metering is off', async () => {
    const { svc, create, aggregate } = make();
    await svc.assertAllowed('t1', 'claude', 'anything');
    await svc.record({ teamId: 't1', provider: 'openai', model: 'gpt-4o-mini', inputTokens: 10, outputTokens: 10 });
    expect(create).not.toHaveBeenCalled();
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('refuses a model with no price (fail closed)', async () => {
    const { svc } = make({ AI_PLATFORM_METERING_ENABLED: 'true' });
    await expect(svc.assertAllowed('t1', 'claude', 'claude-sonnet-9')).rejects.toMatchObject({ status: 402 });
  });

  it('refuses a call without a team to bill', async () => {
    const { svc } = make({ AI_PLATFORM_METERING_ENABLED: 'true' });
    await expect(svc.assertAllowed(null, 'openai', 'gpt-4o-mini')).rejects.toMatchObject({ status: 402 });
  });

  it('allows a call under the cap and refuses at the cap', async () => {
    await expect(
      make({ AI_PLATFORM_METERING_ENABLED: 'true', AI_PLATFORM_TEAM_MONTHLY_CAP_USD: '1' }, 999_999n).svc.assertAllowed(
        't1', 'openai', 'gpt-4o-mini',
      ),
    ).resolves.toBeUndefined();
    await expect(
      make({ AI_PLATFORM_METERING_ENABLED: 'true', AI_PLATFORM_TEAM_MONTHLY_CAP_USD: '1' }, 1_000_000n).svc.assertAllowed(
        't1', 'openai', 'gpt-4o-mini',
      ),
    ).rejects.toMatchObject({ status: 402 });
  });

  it('a cap of 0 refuses every platform call', async () => {
    const { svc } = make({ AI_PLATFORM_METERING_ENABLED: 'true', AI_PLATFORM_TEAM_MONTHLY_CAP_USD: '0' });
    await expect(svc.assertAllowed('t1', 'openai', 'gpt-4o-mini')).rejects.toMatchObject({ status: 402 });
  });

  it('records the provider tokens with cost, markup and price version', async () => {
    const { svc, create } = make({ AI_PLATFORM_METERING_ENABLED: 'true' });
    await svc.record({ teamId: 't1', projectId: 'p1', userId: 'u1', provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1000, outputTokens: 500 });
    expect(create).toHaveBeenCalledTimes(1);
    const data = (create.mock.calls[0] as any[])[0].data;
    expect(data).toMatchObject({ teamId: 't1', projectId: 'p1', inputTokens: 1000, outputTokens: 500, costMicros: 450n, billedMicros: 900n });
    expect(Number(data.markup)).toBe(2);
    expect(data.priceVersion).toBe(AI_PRICE_VERSION);
  });

  it('a failed write never breaks the answer', async () => {
    const { svc, create } = make({ AI_PLATFORM_METERING_ENABLED: 'true' });
    create.mockRejectedValueOnce(new Error('db down'));
    await expect(
      svc.record({ teamId: 't1', provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1, outputTokens: 1 }),
    ).resolves.toBeUndefined();
  });

  it('clamps a silly markup into 2..10 (never below twice the cost)', () => {
    expect(make({ AI_PLATFORM_MARKUP: '0' }).svc.markup()).toBe(2);
    expect(make({ AI_PLATFORM_MARKUP: '1.5' }).svc.markup()).toBe(2);
    expect(make({ AI_PLATFORM_MARKUP: '99' }).svc.markup()).toBe(10);
    expect(make({ AI_PLATFORM_MARKUP: 'abc' }).svc.markup()).toBe(2);
  });

  it('summarises the month in USD', async () => {
    const { svc } = make({ AI_PLATFORM_METERING_ENABLED: 'true' }, 2_500_000n);
    const s = await svc.summary('t1');
    expect(s).toMatchObject({ enabled: true, billedUsd: 2.5, costUsd: 1.25, calls: 3, markup: 2 });
  });
});

describe('margin guard: platform AI is billed at least twice what it costs us', () => {
  const all = [
    ...Object.values(AI_PRICES).flatMap((m) => Object.entries(m)),
    ...Object.values(EMBEDDING_PRICES).flatMap((m) => Object.entries(m ?? {})),
  ];

  it.each(all)('%s: billed >= 2 x listed cost at the lowest allowed markup', (_model, price) => {
    const svc = make({ AI_PLATFORM_MARKUP: '0' }).svc; // clamps to the floor
    for (const [inTok, outTok] of [[1, 0], [7, 3], [1000, 500], [123_457, 0], [2_000_000, 10_000]]) {
      const cost = costMicros(price, inTok, outTok);
      const billed = billedMicros(cost, svc.markup());
      // True provider cost in micro-dollars, at the published rate (fees are covered by `input` >= listedInput).
      const listedIn = price.listedInput ?? price.input;
      const trueCost = inTok * listedIn + outTok * price.output;
      expect(Number(billed)).toBeGreaterThanOrEqual(2 * trueCost);
      expect(billed).toBeGreaterThanOrEqual(2n * cost);
    }
  });

  it('the OpenRouter cost basis covers its credit-purchase fee (8% business plan) on the highest listed rate', () => {
    const p = embeddingPriceFor('openrouter', 'openai/text-embedding-3-small')!;
    expect(p.listedInput).toBeGreaterThanOrEqual(0.022);
    expect(p.input).toBeGreaterThanOrEqual(p.listedInput! * 1.08);
  });
});

describe('AiUsageService embeddings', () => {
  const orSmall = { provider: 'openrouter' as const, model: 'openai/text-embedding-3-small' };
  const oaSmall = { provider: 'openai' as const, model: 'text-embedding-3-small' };

  it('meters OpenRouter even with the switch off (never served for free)', async () => {
    const { svc, create } = make({}, 0n);
    expect(svc.embeddingMetered([orSmall])).toBe(true);
    await expect(svc.assertEmbeddingAllowed(null, [orSmall])).rejects.toMatchObject({ status: 402 });
    await svc.recordEmbedding({ teamId: 't1', projectId: 'p1', ...orSmall, inputTokens: 1_000_000 });
    const data = (create.mock.calls[0] as any[])[0].data;
    expect(data).toMatchObject({ provider: 'openrouter', inputTokens: 1_000_000, outputTokens: 0, costMicros: 24_200n, billedMicros: 48_400n });
  });

  it('leaves OpenAI direct embeddings alone while the switch is off', async () => {
    const { svc, create, aggregate } = make();
    await svc.assertEmbeddingAllowed(null, [oaSmall]);
    await svc.recordEmbedding({ teamId: 't1', ...oaSmall, inputTokens: 10 });
    expect(create).not.toHaveBeenCalled();
    expect(aggregate).not.toHaveBeenCalled();
  });

  it('leaves OpenAI/Cohere embeddings untouched while only chat metering is on (production state)', async () => {
    const { svc, create } = make({ AI_PLATFORM_METERING_ENABLED: 'true', AI_PLATFORM_TEAM_MONTHLY_CAP_USD: '0' }, 999_999_999n);
    expect(svc.embeddingMetered([{ provider: 'openai' }])).toBe(false);
    await expect(svc.assertEmbeddingAllowed(null, [{ provider: 'cohere', model: 'embed-v4.0' }])).resolves.toBeUndefined();
    await expect(svc.assertEmbeddingAllowed('t1', [oaSmall])).resolves.toBeUndefined();
    await svc.recordEmbedding({ teamId: 't1', projectId: 'p1', ...oaSmall, inputTokens: 1_000_000 });
    expect(create).not.toHaveBeenCalled();
  });

  it('meters embeddings on the platform key only with AI_EMBEDDING_METERING_ENABLED=true as well', () => {
    expect(make({ AI_EMBEDDING_METERING_ENABLED: 'true' }).svc.embeddingMetered([{ provider: 'openai' }])).toBe(false);
    expect(
      make({ AI_PLATFORM_METERING_ENABLED: 'true', AI_EMBEDDING_METERING_ENABLED: 'true' }).svc.embeddingMetered([{ provider: 'openai' }]),
    ).toBe(true);
  });

  it('refuses an unpriced embedding model, primary or fallback (fail closed)', async () => {
    const { svc } = make({ AI_PLATFORM_METERING_ENABLED: 'true', AI_EMBEDDING_METERING_ENABLED: 'true' });
    await expect(svc.assertEmbeddingAllowed('t1', [{ provider: 'cohere', model: 'embed-v4.0' }])).rejects.toMatchObject({ status: 402 });
    await expect(svc.assertEmbeddingAllowed('t1', [orSmall, { provider: 'openrouter', model: 'x/unknown' }])).rejects.toMatchObject({ status: 402 });
    await expect(svc.assertEmbeddingAllowed('t1', [orSmall])).resolves.toBeUndefined();
  });

  it('refuses at the monthly cap and while an AI invoice is unpaid', async () => {
    await expect(make({ AI_PLATFORM_TEAM_MONTHLY_CAP_USD: '1' }, 1_000_000n).svc.assertEmbeddingAllowed('t1', [orSmall])).rejects.toMatchObject({ status: 402 });
    const unpaid = make({}, 0n, 1);
    await expect(unpaid.svc.assertEmbeddingAllowed('t1', [orSmall])).rejects.toMatchObject({ response: { error: 'ai_invoice_unpaid' } });
    await expect(
      make({ AI_PLATFORM_METERING_ENABLED: 'true' }, 0n, 1).svc.assertAllowed('t1', 'openai', 'gpt-4o-mini'),
    ).rejects.toMatchObject({ status: 402 });
  });

  it('a tiny call still costs at least one micro-dollar', async () => {
    const { svc, create } = make();
    await svc.recordEmbedding({ teamId: 't1', ...orSmall, inputTokens: 3 });
    expect((create.mock.calls[0] as any[])[0].data).toMatchObject({ costMicros: 1n, billedMicros: 2n });
  });
});
