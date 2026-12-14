import {
  AiUsageInvoicingService,
  closedPeriod,
  microsToCentsUp,
  recordAiUsageInvoiceOutcome,
} from './ai-usage-invoicing.service';

interface Ev {
  id: string;
  teamId: string;
  billedMicros: bigint;
  createdAt: Date;
  invoiceId: string | null;
}

/** In-memory stand-in for the two tables the job touches, with the (team_id, period) unique guard. */
function fakeDb(events: Ev[], subs: Record<string, string | null>) {
  const invoices: any[] = [];
  let seq = 0;
  const matchEv = (e: Ev, w: any) =>
    (w.teamId === undefined || e.teamId === w.teamId) &&
    (w.invoiceId === undefined || e.invoiceId === w.invoiceId) &&
    (w.createdAt?.lt === undefined || e.createdAt < w.createdAt.lt);
  const aiUsageInvoice = {
    findMany: jest.fn(async ({ where }: any) => invoices.filter((r) => r.status === where.status)),
    findUnique: jest.fn(async ({ where }: any) =>
      invoices.find((r) => r.teamId === where.teamId_period.teamId && r.period === where.teamId_period.period) ?? null,
    ),
    create: jest.fn(async ({ data }: any) => {
      if (invoices.some((r) => r.teamId === data.teamId && r.period === data.period)) {
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      }
      const row = { id: `inv${++seq}`, ...data };
      invoices.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: any) => Object.assign(invoices.find((r) => r.id === where.id), data)),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const rows = invoices.filter((r) => (where.id ? r.id === where.id : r.stripeInvoiceId === where.stripeInvoiceId));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    }),
    delete: jest.fn(async ({ where }: any) => invoices.splice(invoices.findIndex((r) => r.id === where.id), 1)[0]),
  };
  const aiUsageEvent = {
    groupBy: jest.fn(async ({ where }: any) => {
      const by = new Map<string, bigint>();
      for (const e of events.filter((e) => matchEv(e, where))) by.set(e.teamId, (by.get(e.teamId) ?? 0n) + e.billedMicros);
      return [...by].map(([teamId, sum]) => ({ teamId, _sum: { billedMicros: sum } }));
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const rows = events.filter((e) => matchEv(e, where));
      rows.forEach((e) => Object.assign(e, data));
      return { count: rows.length };
    }),
    aggregate: jest.fn(async ({ where }: any) => ({
      _sum: { billedMicros: events.filter((e) => matchEv(e, where)).reduce((n, e) => n + e.billedMicros, 0n) },
    })),
  };
  const prisma: any = {
    aiUsageInvoice,
    aiUsageEvent,
    subscription: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.teamId in subs ? { id: `sub-${where.teamId}`, teamId: where.teamId, stripeCustomerId: subs[where.teamId] } : null,
      ),
      update: jest.fn(async () => ({})),
    },
    team: { findUnique: jest.fn(async () => ({ name: 'Team' })) },
    teamMember: { findFirst: jest.fn(async () => ({ user: { email: 'o@example.com' } })) },
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
  };
  return { prisma, invoices, events };
}

function fakeStripe(opts: { cards?: Record<string, boolean>; failCreate?: boolean } = {}) {
  return {
    isEnabled: () => true,
    getOrCreateCustomer: jest.fn(async ({ existingCustomerId }: any) => ({ id: existingCustomerId })),
    getDefaultPaymentMethod: jest.fn(async (cus: string) => (opts.cards?.[cus] === false ? null : { id: `pm_${cus}` })),
    createAiUsageInvoice: jest.fn(async (o: any) => {
      if (opts.failCreate) throw new Error('stripe down');
      return { invoiceId: `in_${o.ref}`, invoiceItemId: `ii_${o.ref}`, status: 'open' };
    }),
  };
}

const NOW = new Date('2027-01-01T03:20:00Z');
const DEC = new Date('2026-12-10T12:00:00Z');
const JAN = new Date('2027-01-01T01:00:00Z'); // current month: not billed yet

function ev(id: string, teamId: string, micros: bigint, createdAt = DEC): Ev {
  return { id, teamId, billedMicros: micros, createdAt, invoiceId: null };
}

function service(db: ReturnType<typeof fakeDb>, stripe: ReturnType<typeof fakeStripe>, env: Record<string, string> = {}) {
  const svc = new AiUsageInvoicingService({ get: (k: string) => ({ AI_USAGE_INVOICING_ENABLED: 'true', ...env })[k] } as any, db.prisma, stripe as any);
  jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn((svc as any).logger, 'error').mockImplementation(() => undefined);
  return svc;
}

describe('AI usage invoicing helpers', () => {
  it('rounds up to whole cents and never gives a fraction away', () => {
    expect(microsToCentsUp(0n)).toBe(0);
    expect(microsToCentsUp(1n)).toBe(1);
    expect(microsToCentsUp(10_000n)).toBe(1);
    expect(microsToCentsUp(10_001n)).toBe(2);
    expect(microsToCentsUp(1_234_567n)).toBe(124);
  });

  it('names the closed month', () => {
    expect(closedPeriod(NOW)).toBe('2026-12');
    expect(closedPeriod(new Date('2027-03-15T00:00:00Z'))).toBe('2027-02');
  });
});

describe('AiUsageInvoicingService.run', () => {
  it('bills one invoice per team for the closed month, rounded up, and leaves the current month alone', async () => {
    const db = fakeDb([ev('e1', 't1', 600_001n), ev('e2', 't1', 400_000n), ev('e3', 't1', 5_000_000n, JAN)], { t1: 'cus_1' });
    const stripe = fakeStripe();
    const r = await service(db, stripe).run(NOW);

    expect(r).toMatchObject({ period: '2026-12', invoiced: 1 });
    expect(stripe.createAiUsageInvoice).toHaveBeenCalledTimes(1);
    expect(stripe.createAiUsageInvoice.mock.calls[0][0]).toMatchObject({
      customerId: 'cus_1',
      paymentMethodId: 'pm_cus_1',
      amountCents: 101, // 1,000,001 micros -> 100.0001 cents -> 101
      metadata: { teamId: 't1', period: '2026-12' },
    });
    expect(db.invoices[0]).toMatchObject({ status: 'open', stripeInvoiceId: 'in_inv1', eventCount: 2, billedMicros: 1_000_001n });
    expect(db.events.find((e) => e.id === 'e3')!.invoiceId).toBeNull();
  });

  it('is idempotent: a rerun (or a second replica) never bills the month twice', async () => {
    const db = fakeDb([ev('e1', 't1', 2_000_000n)], { t1: 'cus_1' });
    const stripe = fakeStripe();
    const svc = service(db, stripe);
    await svc.run(NOW);
    await svc.run(NOW);
    await svc.run(new Date('2027-01-05T03:20:00Z'));
    expect(stripe.createAiUsageInvoice).toHaveBeenCalledTimes(1);
    expect(db.invoices).toHaveLength(1);
  });

  it('carries an amount under the minimum over to the next month', async () => {
    const db = fakeDb([ev('e1', 't1', 499_999n)], { t1: 'cus_1' });
    const stripe = fakeStripe();
    const svc = service(db, stripe);
    expect((await svc.run(NOW)).carriedOver).toBe(1);
    expect(stripe.createAiUsageInvoice).not.toHaveBeenCalled();
    expect(db.events[0].invoiceId).toBeNull();

    // February: January's usage pushes it over; December's carried-over usage rides along.
    db.events.push(ev('e2', 't1', 100_000n, new Date('2027-01-20T00:00:00Z')));
    await svc.run(new Date('2027-02-01T03:20:00Z'));
    expect(stripe.createAiUsageInvoice.mock.calls[0][0]).toMatchObject({ amountCents: 60, metadata: { period: '2027-01' } });
  });

  it('a team without a Stripe customer or card is not billed and keeps its events unbilled', async () => {
    const db = fakeDb([ev('e1', 'nocus', 3_000_000n), ev('e2', 'nocard', 3_000_000n)], { nocus: null, nocard: 'cus_2' });
    const stripe = fakeStripe({ cards: { cus_2: false } });
    const r = await service(db, stripe).run(NOW);
    expect(r).toMatchObject({ invoiced: 0, noPaymentMethod: 2, failed: 0 });
    expect(stripe.createAiUsageInvoice).not.toHaveBeenCalled();
    expect(db.invoices).toHaveLength(0);
    expect(db.events.every((e) => e.invoiceId === null)).toBe(true);
  });

  it('a Stripe failure keeps the reservation and the next run finishes it with the same reference', async () => {
    const db = fakeDb([ev('e1', 't1', 2_000_000n)], { t1: 'cus_1' });
    const failing = fakeStripe({ failCreate: true });
    expect((await service(db, failing).run(NOW)).failed).toBe(1);
    expect(db.invoices[0]).toMatchObject({ status: 'claimed', lastError: 'stripe down' });
    expect(db.events[0].invoiceId).toBe('inv1');

    const ok = fakeStripe();
    await service(db, ok).run(new Date('2027-01-02T03:20:00Z'));
    expect(ok.createAiUsageInvoice).toHaveBeenCalledTimes(1);
    expect(ok.createAiUsageInvoice.mock.calls[0][0]).toMatchObject({ ref: 'inv1', amountCents: 200 });
    expect(db.invoices[0].status).toBe('open');
  });

  it('webhook outcome marks only our AI invoices', async () => {
    const db = fakeDb([], {});
    db.invoices.push({ id: 'inv9', status: 'open', stripeInvoiceId: 'in_9' });
    expect(await recordAiUsageInvoiceOutcome(db.prisma, { id: 'in_x', metadata: {} }, 'payment_failed')).toBe(false);
    expect(
      await recordAiUsageInvoiceOutcome(db.prisma, { id: 'in_9', metadata: { type: 'ai_usage', ai_usage_invoice_id: 'inv9' } }, 'payment_failed'),
    ).toBe(true);
    expect(db.invoices[0].status).toBe('payment_failed');
  });
});

describe('AiUsageInvoicingService switch', () => {
  it('invoices nothing while AI_USAGE_INVOICING_ENABLED is not true', async () => {
    const db = fakeDb([ev('e1', 't1', 5_000_000n)], { t1: 'cus_1' });
    const stripe = fakeStripe();
    const svc = service(db, stripe, { AI_USAGE_INVOICING_ENABLED: 'false' });
    const r = await svc.run(NOW);
    expect(r.invoiced).toBe(0);
    expect(db.invoices.length).toBe(0);
  });
});
