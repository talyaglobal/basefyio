import { ProjectEmbeddingService } from './project-embedding.service';
import { EmbeddingService } from './embedding.service';
import { meteredCandidates } from './providers/embedding-provider.service';
import { resolvePlatformSettings } from './providers/provider-registry';
import { AiUsageService } from '../ai/ai-usage.service';
import { BillingService } from '../billing/billing.service';

const caught = async (p: Promise<unknown>) => p.then(() => null, (e) => e);

describe('meteredCandidates', () => {
  it('lists the platform-key primary and a keyed fallback, never a project key or self-hosted Ollama', () => {
    expect(
      meteredCandidates({
        keySource: 'platform',
        config: { provider: 'openrouter', model: '' },
        fallback: { provider: 'openai', apiKey: 'k' },
      } as any),
    ).toEqual([
      { provider: 'openrouter', model: 'openai/text-embedding-3-small' },
      { provider: 'openai', model: 'text-embedding-3-small' },
    ]);
    expect(meteredCandidates({ keySource: 'project', config: { provider: 'openrouter' }, fallback: null } as any)).toEqual([]);
    expect(meteredCandidates({ keySource: 'platform', config: { provider: 'ollama' }, fallback: null } as any)).toEqual([]);
  });

  it('EMBEDDING_PROVIDER=openrouter makes OpenRouter the platform primary; unset keeps OpenAI', () => {
    const env = (o: Record<string, string>) => ({ get: (k: string) => o[k] });
    const or = resolvePlatformSettings(env({ 'embedding.provider': 'openrouter', 'embedding.openrouter.apiKey': 'k' }));
    expect(or.primary).toMatchObject({ provider: 'openrouter', model: 'openai/text-embedding-3-small', apiKey: 'k' });
    expect(resolvePlatformSettings(env({ 'openai.apiKey': 'o' })).primary).toMatchObject({ provider: 'openai', model: 'text-embedding-3-small' });
  });
});

describe('ProjectEmbeddingService platform-key metering', () => {
  function build(opts: { keySource: 'platform' | 'project'; env?: Record<string, string>; usage?: boolean; capUsed?: bigint }) {
    const resolved = {
      tag: 'openrouter/openai/text-embedding-3-small',
      keySource: opts.keySource,
      endpointIsPlatformHost: true,
      fallback: null,
      config: { provider: 'openrouter', model: 'openai/text-embedding-3-small' },
    } as any;
    const providers = {
      embed: jest.fn(async (_r: unknown, texts: string[]) => ({
        vectors: texts.map(() => [1, 0]),
        tokenCount: 1000,
        provider: 'openrouter',
        model: 'openai/text-embedding-3-small',
        dimensions: 2,
        nativeDimensions: 2,
        usedFallback: false,
        padded: false,
        tag: resolved.tag,
      })),
    };
    const budget = { assertWithinBudget: jest.fn(async () => undefined), record: jest.fn(async () => undefined) };
    const entitlements = { assertTeamCanUsePlatformEmbeddings: jest.fn(async () => undefined) };
    const create = jest.fn(async () => ({}));
    const prisma: any = {
      aiUsageEvent: { create, aggregate: jest.fn(async () => ({ _sum: { billedMicros: opts.capUsed ?? 0n } })) },
      aiUsageInvoice: { count: jest.fn(async () => 0) },
    };
    const usage = opts.usage === false ? undefined : new AiUsageService({ get: (k: string) => opts.env?.[k] } as any, prisma);
    const svc = new ProjectEmbeddingService(providers as any, budget as any, {} as any, entitlements as any, usage);
    jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
    return { svc, providers, create, resolved };
  }

  it('meters an OpenRouter platform-key call with the provider token count, even with the switch off', async () => {
    const { svc, create, resolved } = build({ keySource: 'platform' });
    await svc.embedForProject({ id: 'p1', teamId: 't1' }, ['a', 'b'], { intent: 'document', resolved });
    expect(create).toHaveBeenCalledTimes(1);
    expect((create.mock.calls[0] as any[])[0].data).toMatchObject({
      teamId: 't1',
      projectId: 'p1',
      provider: 'openrouter',
      model: 'openai/text-embedding-3-small',
      inputTokens: 1000,
      outputTokens: 0,
      costMicros: 25n, // 1000 x 0.0242 = 24.2 -> 25
      billedMicros: 50n,
    });
  });

  it('refuses with 402 before calling the provider when the monthly cap is reached', async () => {
    const { svc, providers, resolved } = build({ keySource: 'platform', capUsed: 20_000_000n });
    const err: any = await caught(svc.embedForProject({ id: 'p1', teamId: 't1' }, ['a'], { intent: 'document', resolved }));
    expect(err.getStatus()).toBe(402);
    expect(providers.embed).not.toHaveBeenCalled();
  });

  it('refuses OpenRouter on the platform key when no metering service is wired (never free)', async () => {
    const { svc, providers, resolved } = build({ keySource: 'platform', usage: false });
    const err: any = await caught(svc.embedForProject({ id: 'p1', teamId: 't1' }, ['a'], { intent: 'document', resolved }));
    expect(err.getStatus()).toBe(402);
    expect(providers.embed).not.toHaveBeenCalled();
  });

  it("never meters or bills a project's own key", async () => {
    const { svc, create, providers, resolved } = build({ keySource: 'project', env: { AI_PLATFORM_METERING_ENABLED: 'true' } });
    await svc.embedForProject({ id: 'p1', teamId: 't1' }, ['a'], { intent: 'document', resolved });
    expect(providers.embed).toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('BillingService Stripe webhooks for AI usage invoices', () => {
  function billing() {
    const prisma: any = {
      aiUsageInvoice: { updateMany: jest.fn(async () => ({ count: 1 })) },
      subscription: { findFirst: jest.fn(async () => ({ id: 's1', teamId: 't1', firstFailureAt: null })), update: jest.fn() },
      invoice: { upsert: jest.fn(async () => ({})) },
    };
    const svc = new BillingService(prisma, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
    jest.spyOn((svc as any).logger, 'log').mockImplementation(() => undefined);
    return { svc, prisma };
  }
  const aiInvoice = { id: 'in_1', customer: 'cus_1', amount_paid: 120, amount_due: 120, metadata: { type: 'ai_usage', ai_usage_invoice_id: 'inv1' } };

  it('a failed AI invoice pauses platform AI but neither marks a plan invoice unpaid nor starts the freeze clock', async () => {
    const { svc, prisma } = billing();
    await svc.handleInvoicePaymentFailed(aiInvoice);
    expect(prisma.aiUsageInvoice.updateMany).toHaveBeenCalledWith({ where: { id: 'inv1' }, data: { status: 'payment_failed', stripeInvoiceId: 'in_1' } });
    expect(prisma.invoice.upsert).not.toHaveBeenCalled();
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it('a paid AI invoice is marked paid and recorded like any paid invoice', async () => {
    const { svc, prisma } = billing();
    await svc.handleInvoicePaid(aiInvoice);
    expect(prisma.aiUsageInvoice.updateMany).toHaveBeenCalledWith({ where: { id: 'inv1' }, data: { status: 'paid', stripeInvoiceId: 'in_1' } });
    expect(prisma.invoice.upsert).toHaveBeenCalled();
  });

  it('a plan invoice failure still takes the existing path', async () => {
    const { svc, prisma } = billing();
    await svc.handleInvoicePaymentFailed({ id: 'in_2', customer: 'cus_1', metadata: {} });
    expect(prisma.aiUsageInvoice.updateMany).not.toHaveBeenCalled();
    expect(prisma.invoice.upsert).toHaveBeenCalled();
    expect(prisma.subscription.update).toHaveBeenCalled();
  });
});

describe('EmbeddingService (platform store) metering', () => {
  function build(capUsed = 0n) {
    const resolved = {
      tag: 'openrouter/openai/text-embedding-3-small',
      keySource: 'platform',
      fallback: null,
      config: { provider: 'openrouter', model: 'openai/text-embedding-3-small' },
      provider: { id: 'openrouter', model: 'openai/text-embedding-3-small', endpoint: 'x' },
    };
    const providers = {
      platform: () => resolved,
      describePlatform: () => resolved,
      embed: jest.fn(async (_r: unknown, texts: string[]) => ({
        vectors: texts.map(() => [1, 0]),
        tokenCount: 40,
        provider: 'openrouter',
        model: 'openai/text-embedding-3-small',
        dimensions: 2,
        nativeDimensions: 2,
        usedFallback: false,
        padded: false,
        tag: resolved.tag,
      })),
    };
    const create = jest.fn(async () => ({}));
    const prisma: any = {
      project: { findUnique: jest.fn(async () => ({ teamId: 't-of-p1' })) },
      aiUsageEvent: { create, aggregate: jest.fn(async () => ({ _sum: { billedMicros: capUsed } })) },
      aiUsageInvoice: { count: jest.fn(async () => 0) },
      $queryRawUnsafe: jest.fn(async () => [{ type: 'vector(2)' }]),
    };
    const redis = { get: jest.fn(async () => null), set: jest.fn(async () => 'OK'), incrby: jest.fn(async () => 1), expire: jest.fn(async () => 1) };
    const usage = new AiUsageService({ get: () => undefined } as any, prisma);
    const svc = new EmbeddingService({ get: () => undefined } as any, prisma, redis as any, {} as any, {} as any, providers as any, usage);
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
    jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
    return { svc, providers, create };
  }

  it('bills a scoped RAG query to the team of its project', async () => {
    const { svc, create } = build();
    expect(await svc.generateEmbedding('what is x', 'query', { projectId: 'p1' })).toEqual([1, 0]);
    expect((create.mock.calls[0] as any[])[0].data).toMatchObject({ teamId: 't-of-p1', projectId: 'p1', provider: 'openrouter', inputTokens: 40 });
  });

  it('an unscoped call is refused (null), never served for free', async () => {
    const { svc, providers, create } = build();
    expect(await svc.generateEmbedding('what is x')).toBeNull();
    expect(providers.embed).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('at the cap the call degrades to null without reaching the provider', async () => {
    const { svc, providers } = build(20_000_000n);
    expect(await svc.generateEmbedding('q', 'query', { teamId: 't1' })).toBeNull();
    expect(providers.embed).not.toHaveBeenCalled();
  });
});
