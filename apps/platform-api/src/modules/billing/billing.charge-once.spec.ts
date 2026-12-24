import { ConflictException } from '@nestjs/common';
import { BillingService, chargeOutcomeKnown, chargeRequestDigest } from './billing.service';
import { StripeService } from '../stripe/stripe.service';

/**
 * Card charges a user's request starts (plan upgrade, move-to-Free settlement,
 * payment retry) carry an idempotency key that is the same on a retry of the
 * same request, and plan changes run one at a time per team. In-memory fakes;
 * no call reaches the payment processor.
 */

const PLANS: Record<string, any> = {
  free: {
    id: 'pl-free', name: 'free', displayName: 'Free', priceMonthly: 0, features: null, stripePriceId: null,
    maxProjects: 5, maxTeamMembers: 3, maxStorageBytes: BigInt(2 * 1024 ** 3), maxDbSizeBytes: BigInt(1024 ** 3),
    maxApiRequests: 500_000, maxBandwidthBytes: BigInt(2 * 1024 ** 3), maxMau: 50_000,
  },
  pro: { id: 'pl-pro', name: 'pro', displayName: 'Pro', priceMonthly: 2000, features: null, stripePriceId: 'price_pro' },
  business: { id: 'pl-biz', name: 'business', displayName: 'Business', priceMonthly: 10000, features: null, stripePriceId: 'price_biz' },
};

/** A Redis with the commands billing uses: SET NX EX, GET, INCR, EXPIRE, DEL and the compare-and-delete script. */
function fakeRedis() {
  const store = new Map<string, string>();
  let down = false;
  const guard = () => {
    if (down) throw new Error('ECONNREFUSED');
  };
  const client = {
    set: jest.fn(async (key: string, value: string, ..._args: any[]) => {
      guard();
      const nx = _args.includes('NX');
      if (nx && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (_script: string, _n: number, key: string, token: string) => {
      guard();
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    }),
  };
  return {
    store,
    setDown: (v: boolean) => { down = v; },
    getClient: () => client,
    get: jest.fn(async (k: string) => { guard(); return store.get(k) ?? null; }),
    incr: jest.fn(async (k: string) => { guard(); const n = Number(store.get(k) ?? 0) + 1; store.set(k, String(n)); return n; }),
    expire: jest.fn(async () => { guard(); }),
    del: jest.fn(async (k: string) => { guard(); store.delete(k); }),
    set: jest.fn(async (k: string, v: string) => { guard(); store.set(k, v); }),
  };
}

const past = () => new Date(Date.now() - 24 * 3600 * 1000);

function setup(o: { plan?: string; sub?: Record<string, any>; invoices?: any[] } = {}) {
  const sub: any = {
    id: 'sub-1', teamId: 't1', planId: PLANS[o.plan ?? 'pro'].id, status: 'ACTIVE',
    stripeCustomerId: 'cus_1', stripeSubscriptionId: null, cancelAtPeriodEnd: false,
    // The paid period has ended: no proration credit, so an upgrade charges the full, stable price.
    currentPeriodStart: new Date('2026-11-01T00:00:00Z'), currentPeriodEnd: past(), nextBillingDate: past(),
    billingDayOfMonth: 1, pendingPlanId: null, pendingAmountDue: null, studentDiscountPercent: 0,
    retryCount: 0, firstFailureAt: null,
    ...o.sub,
  };
  const invoices = (o.invoices ?? []).map((i) => ({ ...i }));
  const planOf = () => Object.values(PLANS).find((p: any) => p.id === sub.planId);
  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    subscription: {
      findUnique: jest.fn(async (args: any) => (args.include?.plan ? { ...sub, plan: planOf() } : { ...sub })),
      update: jest.fn(async ({ data }: any) => {
        for (const [k, v] of Object.entries(data)) {
          sub[k] = v && typeof v === 'object' && 'increment' in (v as any) ? (sub[k] ?? 0) + (v as any).increment : v;
        }
        return sub;
      }),
      updateMany: jest.fn(async ({ data }: any) => {
        Object.assign(sub, data);
        return { count: 1 };
      }),
    },
    plan: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.name ? PLANS[where.name] ?? null : Object.values(PLANS).find((p: any) => p.id === where.id) ?? null,
      ),
    },
    invoice: {
      findMany: jest.fn(async () =>
        invoices
          .filter((i) => ['open', 'unpaid', 'payment_failed'].includes(i.status))
          .sort((a, b) => (a.createdAt?.getTime?.() ?? 0) - (b.createdAt?.getTime?.() ?? 0)),
      ),
      findFirst: jest.fn(async () => null),
      findUnique: jest.fn(async ({ where }: any) => {
        const row = invoices.find((i) => i.id === where.id);
        return row ? { ...row } : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = invoices.filter((i) => i.id === where.id && (!where.status?.in || where.status.in.includes(i.status)));
        for (const r of rows) Object.assign(r, data);
        return { count: rows.length };
      }),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      delete: jest.fn(async ({ where }: any) => {
        const at = invoices.findIndex((i) => i.id === where.id);
        if (at >= 0) invoices.splice(at, 1);
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(invoices.find((i) => i.id === where.id) ?? {}, data)),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `inv-${invoices.length + 1}`, ...data };
        invoices.push(row);
        return row;
      }),
    },
    project: { count: jest.fn(async () => 1) },
    teamMember: { count: jest.fn(async () => 1) },
    teamUsage: { findUnique: jest.fn(async () => null) },
    team: { updateMany: jest.fn(async () => ({ count: 0 })), update: jest.fn(async () => ({})) },
    systemSetting: {
      upsert: jest.fn(async () => undefined),
      deleteMany: jest.fn(async () => undefined),
      findUnique: jest.fn(async () => null),
    },
  };
  const card = { id: 'pm_a', customer: 'cus_1', card: { brand: 'visa', last4: '4242', funding: 'credit' } };
  const processor: any = {
    isEnabled: () => true,
    getDefaultPaymentMethod: jest.fn(async () => card),
    createPaymentIntent: jest.fn(async (args: any) => ({ id: `pi_${args.amount}`, status: 'succeeded' })),
    payInvoice: jest.fn(async (id: string) => ({ id, status: 'paid' })),
    cancelSubscription: jest.fn(async () => undefined),
  };
  const redis = fakeRedis();
  const usage: any = {
    getTeamUsage: jest.fn(async () => ({
      storageBytes: BigInt(0), dbSizeBytes: BigInt(0), apiRequestsMonth: 0, bandwidthMonth: BigInt(0), mauCount: 0,
    })),
  };
  const alerts = { raise: jest.fn(async () => undefined) };
  const service = new BillingService(
    prisma, processor, { publish: jest.fn(async () => undefined) } as any, redis as any, {} as any,
    { recordSale: jest.fn(async () => undefined) } as any, {} as any, usage, undefined, alerts as any,
  ) as any;
  jest.spyOn(service, 'assertTeamOwner').mockResolvedValue(undefined);
  const keys = () => processor.createPaymentIntent.mock.calls.map((c: any[]) => c[0].idempotencyKey);
  return { service, prisma, processor, redis, sub, invoices, keys, alerts };
}

const timeout = () => Object.assign(new Error('Request timed out'), { type: 'StripeConnectionError' });
const declined = () =>
  Object.assign(new Error('Your card has insufficient funds.'), { type: 'StripeCardError', statusCode: 402, code: 'card_declined' });

describe('chargeOutcomeKnown', () => {
  it('is true once the processor answered, false for a timeout or a dropped connection', () => {
    expect(chargeOutcomeKnown(declined())).toBe(true);
    expect(chargeOutcomeKnown({ statusCode: 400, type: 'StripeIdempotencyError' })).toBe(true);
    expect(chargeOutcomeKnown({ raw: { statusCode: 500 } })).toBe(true);
    expect(chargeOutcomeKnown(timeout())).toBe(false);
    expect(chargeOutcomeKnown(undefined)).toBe(false);
  });
});

describe('chargeRequestDigest', () => {
  const base = { amount: 2000, currency: 'usd', customerId: 'cus_1', paymentMethodId: 'pm_a', metadata: { teamId: 't1', type: 'x' } };
  it('is stable for the same request and ignores metadata key order', () => {
    expect(chargeRequestDigest(base)).toBe(chargeRequestDigest({ ...base, metadata: { type: 'x', teamId: 't1' } }));
  });
  it('changes with the amount or the card, so a reused key never meets other parameters', () => {
    expect(chargeRequestDigest({ ...base, amount: 2001 })).not.toBe(chargeRequestDigest(base));
    expect(chargeRequestDigest({ ...base, paymentMethodId: 'pm_b' })).not.toBe(chargeRequestDigest(base));
  });
});

describe('the processor client passes the key through', () => {
  it('sends idempotencyKey as the request option, and no option without one', async () => {
    const svc = new StripeService({ get: () => undefined } as any) as any;
    const create = jest.fn(async (_params: any, _options?: any) => ({ id: 'pi_1', status: 'succeeded' }));
    svc.stripe = { paymentIntents: { create } };
    svc.enabled = true;
    const opts = { amount: 500, currency: 'usd', customerId: 'cus_1', paymentMethodId: 'pm_a' };
    await svc.createPaymentIntent({ ...opts, idempotencyKey: 'k1' });
    await svc.createPaymentIntent(opts);
    expect(create.mock.calls[0][1]).toEqual({ idempotencyKey: 'k1' });
    expect(create.mock.calls[1][1]).toBeUndefined();
  });
});

describe('plan upgrade charge', () => {
  it('carries a key named by team, move and period', async () => {
    const { service, keys } = setup();
    await service.changePlan('t1', 'u1', 'business');
    const [key] = keys();
    expect(key).toMatch(/^upgrade:t1:pl-pro:pl-biz:\d+:[0-9a-f]{24}:a0$/);
    expect(key).toContain(`:${new Date('2026-11-01T00:00:00Z').getTime()}:`);
  });

  it('a retry after a timeout sends the same key, so a charge that went through is returned, not repeated', async () => {
    const { service, processor, keys, sub } = setup();
    processor.createPaymentIntent.mockRejectedValueOnce(timeout());
    await expect(service.changePlan('t1', 'u1', 'business')).rejects.toThrow(/Payment failed/);
    expect(sub.planId).toBe('pl-pro');
    await service.changePlan('t1', 'u1', 'business');
    expect(keys()).toHaveLength(2);
    expect(keys()[1]).toBe(keys()[0]);
    expect(sub.planId).toBe('pl-biz');
  });

  it('after a decline the next try is a new attempt, so a topped-up card can pay at once', async () => {
    const { service, processor, keys } = setup();
    processor.createPaymentIntent.mockRejectedValueOnce(declined());
    await expect(service.changePlan('t1', 'u1', 'business')).rejects.toThrow(/insufficient funds/);
    await service.changePlan('t1', 'u1', 'business');
    expect(keys()[0]).toMatch(/:a0$/);
    expect(keys()[1]).toMatch(/:a1$/);
    expect(keys()[1].replace(/a1$/, '')).toBe(keys()[0].replace(/a0$/, ''));
  });

  it('a charge that ends unpaid (3-D Secure, no funds) also moves to a new attempt', async () => {
    const { service, processor, keys } = setup();
    processor.createPaymentIntent.mockResolvedValueOnce({ id: 'pi_x', status: 'requires_payment_method' });
    const err: any = await service.changePlan('t1', 'u1', 'business').catch((e: unknown) => e);
    expect(err.message).toMatch(/Payment failed/);
    expect(err.getResponse()).toMatchObject({ code: 'PAYMENT_FAILED_PLAN_UNCHANGED', details: { status: 'requires_payment_method' } });
    await service.changePlan('t1', 'u1', 'business');
    expect(keys().map((k: string) => k.slice(-2))).toEqual(['a0', 'a1']);
  });

  it('with Redis down the upgrade still charges (no key, no lock), as before', async () => {
    const { service, redis, processor, sub } = setup();
    redis.setDown(true);
    await service.changePlan('t1', 'u1', 'business');
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(processor.createPaymentIntent.mock.calls[0][0].idempotencyKey).toBeUndefined();
    expect(sub.planId).toBe('pl-biz');
  });
});

describe('one billing change per team at a time', () => {
  it('two upgrades at once: one runs and charges, the other gets 409 and charges nothing', async () => {
    const { service, processor } = setup();
    let release!: () => void;
    processor.createPaymentIntent.mockImplementationOnce(
      (args: any) => new Promise((resolve) => { release = () => resolve({ id: `pi_${args.amount}`, status: 'succeeded' }); }),
    );
    const first = service.changePlan('t1', 'u1', 'business');
    await new Promise((r) => setImmediate(r));
    await expect(service.changePlan('t1', 'u1', 'business')).rejects.toBeInstanceOf(ConflictException);
    // A move to Free and a payment retry wait for it too.
    await expect(service.downgradeToFree('t1', 'u1')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.retryPayment('t1', 'u1')).rejects.toBeInstanceOf(ConflictException);
    release();
    await first;
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('releases the lock after a success and after a failure', async () => {
    const { service, processor, redis } = setup();
    processor.createPaymentIntent.mockRejectedValueOnce(declined());
    await expect(service.changePlan('t1', 'u1', 'business')).rejects.toThrow();
    expect(redis.store.has('billing:plan-change:t1')).toBe(false);
    await service.changePlan('t1', 'u1', 'business');
    expect(redis.store.has('billing:plan-change:t1')).toBe(false);
  });

  it('never deletes a lock another request took after ours lapsed', async () => {
    const { service, redis, processor } = setup();
    processor.createPaymentIntent.mockImplementationOnce(async (args: any) => {
      redis.store.set('billing:plan-change:t1', 'someone-else');
      return { id: `pi_${args.amount}`, status: 'succeeded' };
    });
    await service.changePlan('t1', 'u1', 'business');
    expect(redis.store.get('billing:plan-change:t1')).toBe('someone-else');
  });

  it('a move to Free through changePlan does not lock itself out', async () => {
    const later = new Date(Date.now() + 86400000);
    const { service, sub } = setup({ sub: { currentPeriodEnd: later, nextBillingDate: later } });
    const res = await service.changePlan('t1', 'u1', 'free');
    expect(res.scheduled).toBe(true);
    expect(sub.cancelAtPeriodEnd).toBe(true);
  });
});

describe('move-to-Free settlement charges', () => {
  const openInvoice = { id: 'inv-7', stripeInvoiceId: null, status: 'open', amountDue: 2000, amountPaid: 0, currency: 'usd' };

  it('an open invoice is charged under a key named by the invoice, the same on a retry after a timeout', async () => {
    const { service, processor, keys, invoices } = setup({ invoices: [openInvoice] });
    processor.createPaymentIntent.mockRejectedValueOnce(timeout());
    await expect(service.downgradeToFree('t1', 'u1')).rejects.toThrow();
    await service.downgradeToFree('t1', 'u1');
    expect(keys()[0]).toMatch(/^settle:t1:inv-7:[0-9a-f]{24}:a0$/);
    expect(keys()[1]).toBe(keys()[0]);
    expect(invoices[0].status).toBe('paid');
  });

  it('a failed renewal is charged under a key named by the period it follows', async () => {
    const { service, keys } = setup({ sub: { status: 'PAST_DUE', firstFailureAt: new Date() } });
    await service.downgradeToFree('t1', 'u1');
    const stamp = new Date('2026-11-01T00:00:00Z').getTime();
    expect(keys()[0]).toMatch(new RegExp(`^settle-renewal:t1:sub-1:${stamp}:[0-9a-f]{24}:a0$`));
  });
});

describe('payment retry charge', () => {
  it('a missed renewal: the same key on a retry after a timeout, a new attempt after a decline', async () => {
    const { service, processor, keys } = setup({ sub: { status: 'PAST_DUE', firstFailureAt: new Date() } });
    processor.createPaymentIntent.mockRejectedValueOnce(timeout());
    await expect(service.retryPayment('t1', 'u1')).rejects.toThrow(/Payment failed/);
    processor.createPaymentIntent.mockRejectedValueOnce(declined());
    const err: any = await service.retryPayment('t1', 'u1').catch((e: unknown) => e);
    expect(err.message).toMatch(/Payment failed/);
    expect(err.getResponse()).toMatchObject({ code: 'PAYMENT_FAILED_REASON', details: { status: 'refused', reason: expect.stringMatching(/insufficient funds/) } });
    await expect(service.retryPayment('t1', 'u1')).resolves.toMatchObject({ success: true });
    const stamp = new Date('2026-11-01T00:00:00Z').getTime();
    expect(keys()[0]).toMatch(new RegExp(`^retry:t1:sub-1:renewal:${stamp}:[0-9a-f]{24}:a0$`));
    expect(keys()[1]).toBe(keys()[0]);
    expect(keys()[2]).toMatch(/:a1$/);
  });

  it('a failed upgrade is named by its plan and failure episode', async () => {
    const failedAt = new Date('2026-12-01T10:00:00Z');
    const { service, keys } = setup({
      sub: { status: 'PAST_DUE', pendingPlanId: 'pl-biz', pendingAmountDue: 8000, firstFailureAt: failedAt },
    });
    await service.retryPayment('t1', 'u1');
    expect(keys()[0]).toMatch(new RegExp(`^retry:t1:sub-1:pend:pl-biz:${failedAt.getTime()}:[0-9a-f]{24}:a0$`));
  });
});

describe('paying one invoice by card ("Pay now" on an invoice row)', () => {
  const inv = (o: Record<string, any> = {}) => ({
    id: 'inv-a', teamId: 't1', stripeInvoiceId: null, status: 'open', amountDue: 5000, amountPaid: 1500, currency: 'usd',
    createdAt: new Date('2026-12-01T00:00:00Z'), ...o,
  });
  const periodStart = new Date('2026-11-01T00:00:00Z');

  it('charges exactly the outstanding amount of that invoice, never the plan price, and marks it paid', async () => {
    const { service, processor, invoices, keys, sub } = setup({ invoices: [inv()] });
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).resolves.toMatchObject({ success: true });
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(processor.createPaymentIntent.mock.calls[0][0]).toMatchObject({
      amount: 3500, currency: 'usd', customerId: 'cus_1', paymentMethodId: 'pm_a',
      metadata: { teamId: 't1', invoiceId: 'inv-a', type: 'invoice_payment' },
    });
    expect(keys()[0]).toMatch(/^invoice:t1:inv-a:[0-9a-f]{24}:a0$/);
    expect(invoices[0]).toMatchObject({ status: 'paid', amountPaid: 5000, stripeInvoiceId: 'pi_3500' });
    // The plan's period is not restarted by paying an invoice.
    expect(sub.currentPeriodStart).toEqual(periodStart);
    expect(invoices).toHaveLength(1);
  });

  it("refuses another team's invoice and charges nothing", async () => {
    const { service, processor, invoices } = setup({ invoices: [inv({ teamId: 't2' })] });
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toMatchObject({
      response: { code: 'invoice_not_payable', message: 'Invoice not found for this team' },
    });
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
    expect(invoices[0].status).toBe('open');
  });

  it('refuses an unknown, paid, void or fully paid invoice and charges nothing', async () => {
    for (const row of [null, inv({ status: 'paid', amountPaid: 5000 }), inv({ status: 'void' }), inv({ amountPaid: 5000 })]) {
      const { service, processor } = setup({ invoices: row ? [row] : [] });
      await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toMatchObject({ response: { code: 'invoice_not_payable' } });
      expect(processor.createPaymentIntent).not.toHaveBeenCalled();
      expect(processor.payInvoice).not.toHaveBeenCalled();
    }
  });

  it('refuses an invoice id that is not a string', async () => {
    const { service, processor } = setup({ invoices: [inv()] });
    await expect(service.retryPayment('t1', 'u1', undefined, { id: 'inv-a' } as any)).rejects.toThrow(/invoiceId/);
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('a second click after the first paid it is refused: one charge in all', async () => {
    const { service, processor } = setup({ invoices: [inv()] });
    await service.retryPayment('t1', 'u1', undefined, 'inv-a');
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toMatchObject({ response: { code: 'invoice_not_payable' } });
    await expect(service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'nothing_owed' } });
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('two clicks at once: one charges, the other gets 409', async () => {
    const { service, processor } = setup({ invoices: [inv()] });
    let release!: () => void;
    processor.createPaymentIntent.mockImplementationOnce(
      (args: any) => new Promise((resolve) => { release = () => resolve({ id: `pi_${args.amount}`, status: 'succeeded' }); }),
    );
    const first = service.retryPayment('t1', 'u1', undefined, 'inv-a');
    await new Promise((r) => setImmediate(r));
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toBeInstanceOf(ConflictException);
    release();
    await first;
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('the key is the same on a retry after a timeout, and a new attempt only after a decline', async () => {
    const { service, processor, keys, invoices } = setup({ invoices: [inv()] });
    processor.createPaymentIntent.mockRejectedValueOnce(timeout());
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toThrow(/Payment failed/);
    expect(invoices[0].status).toBe('open');
    processor.createPaymentIntent.mockRejectedValueOnce(declined());
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toThrow(/Payment failed/);
    await service.retryPayment('t1', 'u1', undefined, 'inv-a');
    expect(keys()[1]).toBe(keys()[0]);
    expect(keys()[0]).toMatch(/:a0$/);
    expect(keys()[2]).toBe(keys()[0].replace(/a0$/, 'a1'));
    expect(invoices[0].status).toBe('paid');
  });

  it('a charge that does not succeed leaves the invoice unpaid', async () => {
    const { service, processor, invoices } = setup({ invoices: [inv()] });
    processor.createPaymentIntent.mockResolvedValueOnce({ id: 'pi_x', status: 'requires_action' });
    await expect(service.retryPayment('t1', 'u1', undefined, 'inv-a')).rejects.toThrow(/requires_action/);
    expect(invoices[0]).toMatchObject({ status: 'open', amountPaid: 1500, stripeInvoiceId: null });
  });

  it('a processor-hosted invoice is paid on the processor, with no second charge beside it', async () => {
    const { service, processor, invoices } = setup({ invoices: [inv({ stripeInvoiceId: 'in_123', status: 'unpaid' })] });
    await service.retryPayment('t1', 'u1', undefined, 'inv-a');
    expect(processor.payInvoice).toHaveBeenCalledWith('in_123', 'pm_a');
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
    expect(invoices[0]).toMatchObject({ status: 'paid', amountPaid: 5000, stripeInvoiceId: 'in_123' });
  });

  it('a card payment that lands after another route settled the invoice raises a critical alert', async () => {
    const { service, prisma, alerts } = setup({ invoices: [inv()] });
    prisma.invoice.updateMany.mockResolvedValueOnce({ count: 0 });
    await service.retryPayment('t1', 'u1', undefined, 'inv-a');
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ severity: 'critical', kind: 'billing_double_paid:inv-a' }));
  });
});

describe('"Pay now" without an invoice id', () => {
  it('nothing owed: refused, nothing charged, the period does not move', async () => {
    const { service, processor, sub, invoices } = setup();
    await expect(service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'nothing_owed' } });
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
    expect(sub.currentPeriodStart).toEqual(new Date('2026-11-01T00:00:00Z'));
    expect(invoices).toHaveLength(0);
  });

  it('nothing owed with a new card passed: refused before the card is touched', async () => {
    const { service, processor } = setup();
    processor.retrievePaymentMethod = jest.fn();
    await expect(service.retryPayment('t1', 'u1', 'pm_new')).rejects.toMatchObject({ response: { code: 'nothing_owed' } });
    expect(processor.retrievePaymentMethod).not.toHaveBeenCalled();
  });

  it('pays only the oldest outstanding invoice, its exact outstanding amount', async () => {
    const { service, processor, invoices } = setup({
      invoices: [
        { id: 'inv-new', teamId: 't1', stripeInvoiceId: null, status: 'open', amountDue: 9000, amountPaid: 0, currency: 'usd', createdAt: new Date('2026-12-10') },
        { id: 'inv-old', teamId: 't1', stripeInvoiceId: null, status: 'unpaid', amountDue: 1200, amountPaid: 200, currency: 'usd', createdAt: new Date('2026-12-01') },
      ],
    });
    await service.retryPayment('t1', 'u1');
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
    expect(processor.createPaymentIntent.mock.calls[0][0]).toMatchObject({ amount: 1000, metadata: { invoiceId: 'inv-old' } });
    expect(invoices.find((i) => i.id === 'inv-old')!.status).toBe('paid');
    expect(invoices.find((i) => i.id === 'inv-new')!.status).toBe('open');
  });

  it('a processor subscription past due with no invoice row: refused, no plan-price charge', async () => {
    const { service, processor } = setup({ sub: { status: 'PAST_DUE', stripeSubscriptionId: 'sub_x', firstFailureAt: new Date() } });
    await expect(service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'nothing_owed' } });
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('a paid failed renewal cannot be charged again by a second call', async () => {
    const { service, processor } = setup({ sub: { status: 'PAST_DUE', firstFailureAt: new Date() } });
    await service.retryPayment('t1', 'u1');
    await expect(service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'nothing_owed' } });
    expect(processor.createPaymentIntent).toHaveBeenCalledTimes(1);
  });
});

describe('plan change for a team billed by a processor subscription', () => {
  it('an upgrade is refused before any charge or invoice, like a downgrade', async () => {
    const { service, processor, prisma, sub } = setup({ sub: { stripeSubscriptionId: 'sub_x' } });
    await expect(service.changePlan('t1', 'u1', 'business')).rejects.toMatchObject({
      response: { code: 'processor_subscription', message: expect.stringContaining('contact support to move to Business') },
    });
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
    expect(prisma.invoice.create).not.toHaveBeenCalled();
    expect(sub.planId).toBe('pl-pro');
  });

  it('a downgrade is still refused, and the upgrade preview says so before the customer confirms', async () => {
    const { service, processor } = setup({ plan: 'business', sub: { stripeSubscriptionId: 'sub_x' } });
    await expect(service.changePlan('t1', 'u1', 'pro')).rejects.toMatchObject({ response: { code: 'processor_subscription' } });
    const up = setup({ sub: { stripeSubscriptionId: 'sub_x' } });
    await expect(up.service.previewPlanChange('t1', 'u1', 'business')).rejects.toMatchObject({ response: { code: 'processor_subscription' } });
    expect(processor.createPaymentIntent).not.toHaveBeenCalled();
  });

  it('a prepaid team still upgrades as before', async () => {
    const { service, sub } = setup();
    await service.changePlan('t1', 'u1', 'business');
    expect(sub.planId).toBe('pl-biz');
  });
});
