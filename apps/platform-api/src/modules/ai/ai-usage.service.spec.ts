import { AiUsageService } from './ai-usage.service';
import { billedMicros, costMicros, priceFor } from './ai-pricing';

function make(env: Record<string, string> = {}, used = 0n) {
  const create = jest.fn(async () => ({}));
  const aggregate = jest.fn(async () => ({ _sum: { billedMicros: used, costMicros: used / 2n }, _count: { _all: 3 } }));
  const prisma: any = { aiUsageEvent: { create, aggregate } };
  const svc = new AiUsageService({ get: (k: string) => env[k] } as any, prisma);
  return { svc, create, aggregate };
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
    expect(data.priceVersion).toBe('2026-12-01');
  });

  it('a failed write never breaks the answer', async () => {
    const { svc, create } = make({ AI_PLATFORM_METERING_ENABLED: 'true' });
    create.mockRejectedValueOnce(new Error('db down'));
    await expect(
      svc.record({ teamId: 't1', provider: 'openai', model: 'gpt-4o-mini', inputTokens: 1, outputTokens: 1 }),
    ).resolves.toBeUndefined();
  });

  it('clamps a silly markup into 1..10', () => {
    expect(make({ AI_PLATFORM_MARKUP: '0' }).svc.markup()).toBe(1);
    expect(make({ AI_PLATFORM_MARKUP: '99' }).svc.markup()).toBe(10);
    expect(make({ AI_PLATFORM_MARKUP: 'abc' }).svc.markup()).toBe(2);
  });

  it('summarises the month in USD', async () => {
    const { svc } = make({ AI_PLATFORM_METERING_ENABLED: 'true' }, 2_500_000n);
    const s = await svc.summary('t1');
    expect(s).toMatchObject({ enabled: true, billedUsd: 2.5, costUsd: 1.25, calls: 3, markup: 2 });
  });
});
