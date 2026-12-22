import { createHmac } from 'crypto';
import { Logger } from '@nestjs/common';
import { PayfyioService } from './payfyio.service';
import { BillingService } from './billing.service';
import { BillingController } from './billing.controller';

/**
 * Payfyio sits beside the card and PayPal flows. Everything here runs against
 * in-memory fakes: no request reaches Payfyio or the card processor.
 */

const SECRET = 'whsec_test_only';
const sign = (body: string, t: number, secret = SECRET) =>
  `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const nowSec = () => Math.floor(Date.now() / 1000);

function setEnv(on = true) {
  process.env.PAYFYIO_SECRET_KEY = on ? 'sk_test_only' : '';
  process.env.PAYFYIO_PUBLIC_ID = on ? 'pub_test' : '';
  process.env.PAYFYIO_WEBHOOK_SECRET = on ? SECRET : '';
}

const env = { ...process.env };
beforeEach(() => {
  for (const m of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined);
});
afterEach(() => {
  process.env = { ...env };
  jest.restoreAllMocks();
});

describe('PayfyioService', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    setEnv();
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  it('is enabled only when the secret key, public id and webhook secret are all set', () => {
    expect(new PayfyioService().isEnabled()).toBe(true);
    for (const k of ['PAYFYIO_SECRET_KEY', 'PAYFYIO_PUBLIC_ID', 'PAYFYIO_WEBHOOK_SECRET']) {
      setEnv();
      process.env[k] = '';
      expect(new PayfyioService().isEnabled()).toBe(false);
    }
  });

  it('creates a session token with a decimal amount, upper-case currency, bearer key and a timeout', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ sessionToken: 'st_1', expiresAt: 'x' }) });
    const r = await new PayfyioService().createSessionToken({ amountCents: 2500, currency: 'usd', orderId: 'inv1', returnUrl: 'https://app/r' });
    expect(r.sessionToken).toBe('st_1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.payfyio.com/api/v1/checkout/session-token');
    expect(init.headers.Authorization).toBe('Bearer sk_test_only');
    expect(init.signal).toBeDefined();
    expect(JSON.parse(init.body)).toEqual({ amount: '25.00', currency: 'USD', orderId: 'inv1', returnUrl: 'https://app/r' });
  });

  it('retries without the return URL when Payfyio rejects its origin, so the customer can still pay', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => '{"code":"VALIDATION_FAILED","message":"returnUrl must be an https URL on one of the project allowed origins"}',
      })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ sessionToken: 'st_2' }) });
    const r = await new PayfyioService().createSessionToken({ amountCents: 100, currency: 'usd', orderId: 'inv2', returnUrl: 'https://app/r' });
    expect(r.sessionToken).toBe('st_2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).returnUrl).toBe('https://app/r');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ amount: '1.00', currency: 'USD', orderId: 'inv2' });
  });

  it('does not retry other Payfyio errors', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => 'boom' });
    await expect(
      new PayfyioService().createSessionToken({ amountCents: 100, currency: 'usd', orderId: 'inv3', returnUrl: 'https://app/r' }),
    ).rejects.toThrow('Payfyio request failed (500)');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lists payments by order id', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ payments: [{ id: 'p1', orderId: 'r:a:b', status: 'initiated' }], nextCursor: null }) });
    const list = await new PayfyioService().listPayments('r:a:b');
    expect(list).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.payfyio.com/api/v1/payments?orderId=r%3Aa%3Ab');
  });

  it('accepts a valid signature and refuses a tampered, wrong-key, malformed or stale one', () => {
    const svc = new PayfyioService();
    const body = JSON.stringify({ id: 'evt_1', type: 'webhook.test', data: {} });
    const t = nowSec();
    expect(svc.verifyWebhook(Buffer.from(body), sign(body, t))).toEqual({ event: JSON.parse(body) });
    expect(svc.verifyWebhook(Buffer.from(body.replace('test', 'tesT')), sign(body, t))).toEqual({ error: 'invalid' });
    expect(svc.verifyWebhook(Buffer.from(body), sign(body, t, 'other'))).toEqual({ error: 'invalid' });
    expect(svc.verifyWebhook(Buffer.from(body), 'garbage')).toEqual({ error: 'invalid' });
    expect(svc.verifyWebhook(Buffer.from(body), undefined)).toEqual({ error: 'invalid' });
    expect(svc.verifyWebhook(Buffer.from(body), sign(body, t - 301))).toEqual({ error: 'stale', event: JSON.parse(body) });
    expect(svc.verifyWebhook(Buffer.from(body), sign(body, t - 301, 'other'))).toEqual({ error: 'invalid' });
    expect(svc.verifyWebhook(Buffer.from(body), sign(body, t - 290))).toHaveProperty('event');
  });
});

// ── BillingService against an in-memory world ─────────────────────────────

const PLANS: Record<string, any> = {
  free: { id: 'pl-free', name: 'free', displayName: 'Free', priceMonthly: 0, features: null, stripePriceId: null },
  pro: { id: 'pl-pro', name: 'pro', displayName: 'Pro', priceMonthly: 2000, features: null, stripePriceId: 'price_pro' },
  business: { id: 'pl-biz', name: 'business', displayName: 'Business', priceMonthly: 10000, features: null, stripePriceId: 'price_biz' },
};
const planById = (id: string) => Object.values(PLANS).find((p) => p.id === id) ?? null;
const FAIL_DAY = new Date('2026-12-01T10:00:00Z');

const same = (a: any, b: any) =>
  a instanceof Date || b instanceof Date ? !!a && !!b && new Date(a).getTime() === new Date(b).getTime() : (a ?? null) === (b ?? null);
function matches(row: any, where: any): boolean {
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (k === 'OR') return v.some((w: any) => matches(row, w));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(row[k]);
      if ('not' in v) return (row[k] ?? null) !== v.not;
    }
    return same(row[k], v);
  });
}

interface WorldOpts {
  sub?: Record<string, any>;
  frozen?: boolean;
  invoices?: any[];
  enabled?: boolean;
  payments?: Array<{ id: string; orderId: string; status: string }>;
  marker?: { orderId: string; at: number };
  chargeFails?: boolean;
}

function world(o: WorldOpts = {}) {
  let state = {
    sub: {
      id: 'sub-1', teamId: 't1', planId: 'pl-pro', status: 'ACTIVE', stripeCustomerId: 'cus_1', stripeSubscriptionId: null,
      // The paid period began a month ago, so the renewal due today has not been charged yet.
      cancelAtPeriodEnd: false, currentPeriodStart: new Date(Date.now() - 30 * 86400000), currentPeriodEnd: new Date(Date.now() + 86400000),
      nextBillingDate: null, billingDayOfMonth: new Date().getDate(), retryCount: 0, lastRetryDate: null, firstFailureAt: null,
      pendingPlanId: null, pendingAmountDue: null, studentDiscountPercent: 0,
      ...o.sub,
    } as any,
    team: { id: 't1', accountStatus: o.frozen ? 'FROZEN' : 'ACTIVE' },
    invoices: (o.invoices ?? []).map((i) => ({ ...i })) as any[],
  };
  const charges: number[] = [];
  const full = () => ({ ...state.sub, plan: planById(state.sub.planId), team: { ...state.team } });
  let failInvoiceCreate = 0;

  const prisma: any = {
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })) },
    subscription: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        if (where.teamId !== 't1' && where.id !== state.sub.id) return null;
        return include ? full() : { ...state.sub };
      }),
      findMany: jest.fn(async (args: any) => (args.select ? [] : [full()])),
      update: jest.fn(async ({ data }: any) => {
        for (const [k, v] of Object.entries(data)) state.sub[k] = v && typeof v === 'object' && 'increment' in (v as any) ? state.sub[k] + (v as any).increment : v;
        return state.sub;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(state.sub, where)) return { count: 0 };
        Object.assign(state.sub, data);
        return { count: 1 };
      }),
    },
    plan: { findUnique: jest.fn(async ({ where }: any) => (where.name ? PLANS[where.name] ?? null : planById(where.id))) },
    invoice: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.invoices.find((i) => (where.id ? i.id === where.id : i.stripeInvoiceId === where.stripeInvoiceId)) ?? null,
      ),
      findMany: jest.fn(async () => state.invoices.filter((i) => ['open', 'unpaid', 'payment_failed'].includes(i.status))),
      findFirst: jest.fn(async () => null),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      delete: jest.fn(async ({ where }: any) => { state.invoices = state.invoices.filter((i) => i.id !== where.id); }),
      create: jest.fn(async ({ data }: any) => {
        if (failInvoiceCreate > 0) {
          failInvoiceCreate--;
          throw new Error('connection lost');
        }
        if (data.stripeInvoiceId && state.invoices.some((i) => i.stripeInvoiceId === data.stripeInvoiceId)) throw new Error('P2002 unique');
        const row = { id: `inv-${state.invoices.length + 1}`, amountPaid: 0, ...data };
        state.invoices.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(state.invoices.find((i) => i.id === where.id), data)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = state.invoices.filter((i) => matches(i, where));
        rows.forEach((r) => Object.assign(r, data));
        return { count: rows.length };
      }),
    },
    team: {
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(state.team, where)) return { count: 0 };
        Object.assign(state.team, data);
        return { count: 1 };
      }),
      update: jest.fn(async ({ data }: any) => Object.assign(state.team, data)),
    },
    systemSetting: {
      findUnique: jest.fn(async () => null),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(async () => undefined),
    },
    // An interactive transaction: everything written inside is undone when it throws.
    $transaction: jest.fn(async (fn: (tx: any) => unknown) => {
      const snapshot = structuredClone(state);
      try {
        return await fn(prisma);
      } catch (e) {
        state = snapshot;
        throw e;
      }
    }),
  };

  const stripe: any = {
    isEnabled: () => true,
    getDefaultPaymentMethod: jest.fn(async () => ({ id: 'pm_1' })),
    createPaymentIntent: jest.fn(async (args: any) => {
      charges.push(args.amount);
      return { id: `pi_${charges.length}`, status: o.chargeFails ? 'requires_payment_method' : 'succeeded' };
    }),
  };
  const store = new Map<string, string>();
  if (o.marker) store.set(`payfyio:open:${o.marker.orderId}`, JSON.stringify({ at: o.marker.at }));
  const redisClient = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => { store.set(k, v); return 'OK'; }),
  };
  const redis: any = { getClient: () => redisClient, del: jest.fn(async (k: string) => void store.delete(k)) };
  const payfyio: any = {
    isEnabled: () => o.enabled ?? true,
    publicId: 'pub_test',
    listPayments: jest.fn(async () => o.payments ?? []),
    createSessionToken: jest.fn(async () => ({ sessionToken: 'st_1' })),
  };
  const alerts: any = { raise: jest.fn(async () => undefined), resolve: jest.fn(async () => undefined) };
  const quickbooks: any = { recordSale: jest.fn(async () => undefined) };
  const realtime: any = { publish: jest.fn(async () => undefined) };
  const service = new BillingService(prisma, stripe, realtime, redis, {} as any, quickbooks, {} as any, undefined, payfyio, alerts) as any;
  return {
    service, prisma, stripe, redis, redisClient, store, payfyio, alerts, quickbooks, charges,
    get state() { return state; },
    failNextInvoiceCreate: () => { failInvoiceCreate = 1; },
  };
}

const succeeded = (orderId: string, amount: string, over: Record<string, unknown> = {}) => ({
  id: `evt_${orderId}`,
  type: 'payment.succeeded',
  data: { paymentId: 'pay_1', orderId, amount, currency: 'USD', status: 'succeeded', ...over },
});
const openInvoice = (over: Record<string, unknown> = {}) => ({
  id: 'inv1', teamId: 't1', status: 'open', amountDue: 2500, amountPaid: 0, currency: 'usd', stripeInvoiceId: null, ...over,
});
const renewalDebt = { status: 'PAST_DUE', firstFailureAt: FAIL_DAY, retryCount: 2 };
const upgradeDebt = { status: 'PAST_DUE', firstFailureAt: FAIL_DAY, pendingPlanId: 'pl-biz', pendingAmountDue: 8000 };
const RENEWAL_ORDER = 'r:sub-1:20261201';
const upgradeOrder = (w: any) => w.service.payfyioDebtOf({ ...w.state.sub, plan: PLANS.pro }).orderId as string;

describe('Payfyio invoice payments', () => {
  it('hides everything when the env is missing', async () => {
    const w = world({ enabled: false, sub: renewalDebt, invoices: [openInvoice()] });
    await expect(w.service.getPayfyioDebt('t1', 'u1')).resolves.toEqual({ payable: false });
    await expect(w.service.createPayfyioInvoiceSession('t1', 'u1', 'inv1')).rejects.toThrow(/not available/);
    await expect(w.service.createPayfyioDebtSession('t1', 'u1')).rejects.toThrow(/not available/);
    expect(w.payfyio.createSessionToken).not.toHaveBeenCalled();
  });

  it('opens a session for the server-side outstanding amount and marks the team', async () => {
    const w = world({ invoices: [openInvoice({ amountPaid: 500 })], payments: [{ id: 'p0', orderId: 'inv1', status: 'initiated' }] });
    await expect(w.service.createPayfyioInvoiceSession('t1', 'u1', 'inv1')).resolves.toEqual({ sessionToken: 'st_1', publicId: 'pub_test' });
    expect(w.payfyio.listPayments).toHaveBeenCalledWith('inv1');
    expect(w.payfyio.createSessionToken).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: 2000, currency: 'usd', orderId: 'inv1', returnUrl: expect.stringContaining('/dashboard/billing?payfyio=return') }),
    );
    expect(JSON.parse(w.store.get('payfyio:open:inv1')!)).toHaveProperty('at');
  });

  it("refuses another team's invoice, a Stripe-hosted invoice and a paid one, without calling Payfyio", async () => {
    for (const inv of [openInvoice({ teamId: 'other' }), openInvoice({ stripeInvoiceId: 'in_1' }), openInvoice({ status: 'paid' })]) {
      const w = world({ invoices: [inv] });
      await expect(w.service.createPayfyioInvoiceSession('t1', 'u1', 'inv1')).rejects.toThrow();
      expect(w.payfyio.listPayments).not.toHaveBeenCalled();
    }
    const w = world({ invoices: [openInvoice({ stripeInvoiceId: 'in_1' })] });
    await expect(w.service.createPayfyioInvoiceSession('t1', 'u1', 'inv1')).rejects.toThrow('cannot be paid with another method');
  });

  it('refuses a second checkout while a payment for the order is taken or in flight', async () => {
    for (const status of ['succeeded', 'processing', '3ds_pending', 'needs_review', 'authorized']) {
      const w = world({ invoices: [openInvoice()], payments: [{ id: 'p0', orderId: 'inv1', status }] });
      await expect(w.service.createPayfyioInvoiceSession('t1', 'u1', 'inv1')).rejects.toThrow(/already complete or in progress/);
      expect(w.payfyio.createSessionToken).not.toHaveBeenCalled();
    }
  });

  it('settles a matching payment once: invoice paid with the payment reference, freeze lifted, sale recorded', async () => {
    const w = world({ frozen: true, sub: renewalDebt, invoices: [openInvoice()], marker: { orderId: 'inv1', at: Date.now() } });
    await expect(w.service.handlePayfyioEvent(succeeded('inv1', '25.00'))).resolves.toBe('settled');
    expect(w.state.invoices[0]).toMatchObject({ status: 'paid', amountPaid: 2500, stripeInvoiceId: 'payfyio_pay_1' });
    expect(w.state.team.accountStatus).toBe('ACTIVE');
    expect(w.state.sub).toMatchObject({ status: 'ACTIVE', firstFailureAt: null });
    expect(w.quickbooks.recordSale).toHaveBeenCalledWith('inv1');
    expect(w.store.has('payfyio:open:inv1')).toBe(false);
    // The same payment again: no alert, nothing written.
    await expect(w.service.handlePayfyioEvent(succeeded('inv1', '25.00'))).resolves.toBe('duplicate');
    expect(w.alerts.raise).not.toHaveBeenCalled();
    expect(w.quickbooks.recordSale).toHaveBeenCalledTimes(1);
  });

  it('keeps an existing non-processor reference on the invoice', async () => {
    const w = world({ invoices: [openInvoice({ stripeInvoiceId: 'manual_ref' })] });
    await expect(w.service.handlePayfyioEvent(succeeded('inv1', '25.00'))).resolves.toBe('settled');
    expect(w.state.invoices[0]).toMatchObject({ status: 'paid', stripeInvoiceId: 'manual_ref' });
  });

  it('alerts and settles nothing on an amount or currency mismatch', async () => {
    for (const ev of [succeeded('inv1', '24.99'), succeeded('inv1', '25.00', { currency: 'EUR' }), succeeded('inv1', 'abc')]) {
      const w = world({ invoices: [openInvoice()] });
      await expect(w.service.handlePayfyioEvent(ev)).resolves.toBe('alerted');
      expect(w.state.invoices[0].status).toBe('open');
      expect(w.alerts.raise).toHaveBeenCalledTimes(1);
    }
  });

  it('alerts (possible refund) when the invoice was already paid by another route', async () => {
    const w = world({ invoices: [openInvoice({ status: 'paid', amountPaid: 2500, stripeInvoiceId: 'pi_card' })] });
    await expect(w.service.handlePayfyioEvent(succeeded('inv1', '25.00'))).resolves.toBe('alerted');
    expect(w.state.invoices[0].stripeInvoiceId).toBe('pi_card');
    const kind = w.alerts.raise.mock.calls[0][0].kind;
    expect(kind).toMatch(/^payfyio:[0-9a-f]{16}$/);
    expect(kind.length).toBeLessThanOrEqual(60);
  });

  it('a stale signed delivery raises a critical alert with a short kind', async () => {
    const w = world();
    await w.service.alertStalePayfyioWebhook(succeeded('inv1', '25.00'));
    const call = w.alerts.raise.mock.calls[0][0];
    expect(call.kind).toMatch(/^payfyio:stale:[0-9a-f]{16}$/);
    expect(call.kind.length).toBeLessThanOrEqual(60);
    expect(call.severity).toBe('critical');
  });

  it('alerts on an unknown order, never a silent success', async () => {
    const w = world();
    await expect(w.service.handlePayfyioEvent(succeeded('nope', '25.00'))).resolves.toBe('alerted');
    await expect(w.service.handlePayfyioEvent(succeeded('r:unknown-sub:20261201', '20.00', { paymentId: 'pay_2' }))).resolves.toBe('alerted');
    expect(w.alerts.raise).toHaveBeenCalledTimes(2);
  });

  it('alerts on a refund or cancel and never changes the invoice; logs a failure; acknowledges tests', async () => {
    const w = world({ invoices: [openInvoice({ status: 'paid', amountPaid: 2500, stripeInvoiceId: 'payfyio_pay_1' })] });
    await expect(w.service.handlePayfyioEvent({ id: 'e1', type: 'refund.completed', data: { paymentId: 'pay_1', orderId: 'inv1' } })).resolves.toBe('alerted');
    await expect(w.service.handlePayfyioEvent({ id: 'e2', type: 'payment.canceled', data: { paymentId: 'pay_3', orderId: 'inv1' } })).resolves.toBe('alerted');
    await expect(w.service.handlePayfyioEvent({ id: 'e3', type: 'payment.failed', data: { paymentId: 'pay_4', orderId: 'inv1' } })).resolves.toBe('logged');
    await expect(w.service.handlePayfyioEvent({ id: 'e4', type: 'webhook.test' })).resolves.toBe('ignored');
    expect(w.state.invoices[0]).toMatchObject({ status: 'paid', stripeInvoiceId: 'payfyio_pay_1' });
    expect(w.alerts.raise).toHaveBeenCalledTimes(2);
  });
});

describe('Payfyio for a failed renewal or upgrade (no invoice row)', () => {
  it('a failed renewal is payable for the discounted plan price; nothing is created at click time', async () => {
    const w = world({ sub: { ...renewalDebt, studentDiscountPercent: 50 } });
    await expect(w.service.getPayfyioDebt('t1', 'u1')).resolves.toEqual({ payable: true, kind: 'renewal', amountCents: 1000, currency: 'usd' });
    await w.service.createPayfyioDebtSession('t1', 'u1');
    expect(w.payfyio.createSessionToken).toHaveBeenCalledWith(expect.objectContaining({ orderId: RENEWAL_ORDER, amountCents: 1000 }));
    expect(w.state.invoices).toHaveLength(0);
    expect(w.prisma.invoice.create).not.toHaveBeenCalled();
  });

  it('a failed upgrade is payable for its pending amount, with an id within Payfyio limits', async () => {
    const w = world({ sub: upgradeDebt });
    await expect(w.service.getPayfyioDebt('t1', 'u1')).resolves.toMatchObject({ payable: true, kind: 'upgrade', amountCents: 8000 });
    await w.service.createPayfyioDebtSession('t1', 'u1');
    const orderId = w.payfyio.createSessionToken.mock.calls[0][0].orderId as string;
    expect(orderId).toMatch(/^u:sub-1:[0-9a-f]{8}:20261201$/);
    const real = `u:${'0'.repeat(36)}:abcdef01:20261201`;
    expect(real.length).toBeLessThanOrEqual(64);
    expect(orderId).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
  });

  it('nothing is payable for a healthy subscription, a processor subscription or an unknown episode', async () => {
    for (const sub of [{}, { ...renewalDebt, stripeSubscriptionId: 'sub_x' }, { status: 'PAST_DUE', firstFailureAt: null }]) {
      const w = world({ sub });
      await expect(w.service.getPayfyioDebt('t1', 'u1')).resolves.toEqual({ payable: false });
      await expect(w.service.createPayfyioDebtSession('t1', 'u1')).rejects.toThrow(/no failed renewal/);
    }
  });

  it('settles a failed renewal in one go: period advanced, paid invoice, freeze lifted; a repeat is a no-op', async () => {
    const w = world({ frozen: true, sub: renewalDebt });
    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '20.00'))).resolves.toBe('settled');
    expect(w.state.sub).toMatchObject({ status: 'ACTIVE', firstFailureAt: null, retryCount: 0, planId: 'pl-pro' });
    expect(w.state.sub.lastRetryDate).toBeInstanceOf(Date);
    expect(w.state.sub.nextBillingDate.getTime()).toBeGreaterThan(Date.now());
    expect(w.state.invoices).toEqual([expect.objectContaining({ status: 'paid', amountDue: 2000, amountPaid: 2000, stripeInvoiceId: 'payfyio_pay_1' })]);
    expect(w.state.team.accountStatus).toBe('ACTIVE');
    expect(w.quickbooks.recordSale).toHaveBeenCalledWith('inv-1');

    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '20.00'))).resolves.toBe('duplicate');
    expect(w.state.invoices).toHaveLength(1);
    expect(w.alerts.raise).not.toHaveBeenCalled();
  });

  it('settles a failed upgrade by applying the pending plan', async () => {
    const w = world({ sub: upgradeDebt });
    await w.service.createPayfyioDebtSession('t1', 'u1');
    const orderId = w.payfyio.createSessionToken.mock.calls[0][0].orderId;
    await expect(w.service.handlePayfyioEvent(succeeded(orderId, '80.00'))).resolves.toBe('settled');
    expect(w.state.sub).toMatchObject({ planId: 'pl-biz', pendingPlanId: null, pendingAmountDue: null, status: 'ACTIVE', firstFailureAt: null });
    expect(w.state.invoices[0]).toMatchObject({ amountPaid: 8000, stripeInvoiceId: 'payfyio_pay_1' });
  });

  it('applies nothing and alerts when the debt changed since the checkout opened', async () => {
    const w = world({ sub: upgradeDebt });
    await w.service.createPayfyioDebtSession('t1', 'u1');
    const orderId = w.payfyio.createSessionToken.mock.calls[0][0].orderId;
    w.state.sub.pendingAmountDue = 9000; // a different upgrade attempt since
    await expect(w.service.handlePayfyioEvent(succeeded(orderId, '80.00'))).resolves.toBe('alerted');
    expect(w.state.sub.planId).toBe('pl-pro');
    expect(w.state.invoices).toHaveLength(0);
  });

  it('a redelivery after a mid-transaction error completes the job once', async () => {
    const w = world({ frozen: true, sub: renewalDebt });
    w.failNextInvoiceCreate();
    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '20.00'))).rejects.toThrow('connection lost');
    expect(w.state.sub.firstFailureAt).toEqual(FAIL_DAY);
    expect(w.state.team.accountStatus).toBe('FROZEN');
    expect(w.quickbooks.recordSale).not.toHaveBeenCalled();
    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '20.00'))).resolves.toBe('settled');
    expect(w.state.invoices).toHaveLength(1);
    expect(w.state.team.accountStatus).toBe('ACTIVE');
  });

  it('paying an old invoice row never starts a new period', async () => {
    const before = new Date('2026-11-01T00:00:00Z');
    const w = world({ sub: { ...renewalDebt, nextBillingDate: before, currentPeriodStart: before }, invoices: [openInvoice()] });
    await expect(w.service.handlePayfyioEvent(succeeded('inv1', '25.00'))).resolves.toBe('settled');
    expect(w.state.sub.nextBillingDate).toEqual(before);
    expect(w.state.sub.currentPeriodStart).toEqual(before);
  });
});

describe('card paths and an open Payfyio checkout', () => {
  const old = () => Date.now() - 60 * 60 * 1000;

  it('the renewal job skips a team whose checkout is still open, without recording a failure', async () => {
    const w = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: Date.now() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'initiated' }] });
    const r = await w.service.processRecurringCharges();
    expect(w.charges).toEqual([]);
    expect(r).toMatchObject({ processed: 0, failed: 0 });
    expect(w.state.sub.retryCount).toBe(2);
    expect(w.prisma.invoice.deleteMany).not.toHaveBeenCalled();
  });

  it('the renewal job skips while a Payfyio payment is in flight, and charges once the checkout is stale', async () => {
    const busy = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'processing' }] });
    await busy.service.processRecurringCharges();
    expect(busy.charges).toEqual([]);

    const stale = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'initiated' }] });
    await stale.service.processRecurringCharges();
    expect(stale.charges).toEqual([2000]);
  });

  it('"Pay now", an upgrade and the move to Free refuse while a Payfyio payment is taken or in flight', async () => {
    const opts = { sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'succeeded' }] };
    const a = world(opts);
    await expect(a.service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'payfyio_payment_pending' } });
    const b = world({ ...opts, sub: upgradeDebt });
    b.store.set(`payfyio:open:${upgradeOrder(b)}`, JSON.stringify({ at: old() }));
    await expect(b.service.changePlan('t1', 'u1', 'business')).rejects.toMatchObject({ response: { code: 'payfyio_payment_pending' } });
    expect(b.prisma.invoice.create).not.toHaveBeenCalled();
    const c = world(opts);
    await expect(c.service.settleOutstanding('t1', { ...c.state.sub, plan: PLANS.pro }, { invoices: [], renewal: 2000 })).rejects.toMatchObject({
      response: { code: 'payfyio_payment_pending' },
    });
    for (const x of [a, b, c]) expect(x.charges).toEqual([]);
  });

  it('downgrade to Free while Payfyio paid the renewal charges nothing; the webhook then settles it once', async () => {
    const w = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'succeeded' }] });
    await expect(w.service.settleOutstanding('t1', { ...w.state.sub, plan: PLANS.pro }, { invoices: [], renewal: 2000 })).rejects.toThrow();
    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '20.00'))).resolves.toBe('settled');
    expect(w.charges).toEqual([]);
    expect(w.state.invoices).toHaveLength(1);
  });

  it('card and Payfyio paying the same debt: the card wins, the late Payfyio payment raises the refund alert', async () => {
    const w = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'initiated' }] });
    await expect(w.service.retryPayment('t1', 'u1')).resolves.toMatchObject({ success: true });
    expect(w.charges).toEqual([2000]);
    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '20.00'))).resolves.toBe('alerted');
    expect(w.alerts.raise).toHaveBeenCalledTimes(1);
    expect(w.state.invoices.filter((i) => i.stripeInvoiceId?.startsWith('payfyio_'))).toHaveLength(0);
  });

  it('Redis or Payfyio unreachable: the card path behaves as before', async () => {
    const w = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: Date.now() } });
    w.payfyio.listPayments.mockRejectedValue(new Error('timeout'));
    await expect(w.service.retryPayment('t1', 'u1')).resolves.toMatchObject({ success: true });
    const r = world({ sub: renewalDebt });
    r.redisClient.get.mockRejectedValue(new Error('ECONNREFUSED'));
    await r.service.processRecurringCharges();
    expect(r.charges).toEqual([2000]);
  });

  it('an abandoned checkout blocks neither "Pay now", nor an upgrade, nor the move to Free', async () => {
    const abandoned = [{ id: 'p', orderId: RENEWAL_ORDER, status: 'initiated' }];
    const a = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: abandoned });
    await expect(a.service.retryPayment('t1', 'u1')).resolves.toMatchObject({ success: true });
    const b = world({ sub: upgradeDebt, payments: abandoned });
    b.store.set(`payfyio:open:${upgradeOrder(b)}`, JSON.stringify({ at: old() }));
    await expect(b.service.changePlan('t1', 'u1', 'business')).resolves.toMatchObject({ message: expect.stringContaining('upgraded') });
    const c = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: abandoned });
    await c.service.settleOutstanding('t1', { ...c.state.sub, plan: PLANS.pro }, { invoices: [], renewal: 2000 });
    expect([a.charges, b.charges, c.charges]).toEqual([[2000], [expect.any(Number)], [2000]]);
  });

  it('an alerted (unapplied) Payfyio payment releases the card', async () => {
    const w = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'succeeded' }] });
    await expect(w.service.handlePayfyioEvent(succeeded(RENEWAL_ORDER, '19.00'))).resolves.toBe('alerted');
    expect(w.store.has(`payfyio:open:${RENEWAL_ORDER}`)).toBe(false);
    await expect(w.service.retryPayment('t1', 'u1')).resolves.toMatchObject({ success: true });
    expect(w.charges).toEqual([2000]);
  });

  it('a failed or canceled attempt keeps the marker: it does not block, but a retry in the same checkout is seen', async () => {
    for (const type of ['payment.failed', 'payment.canceled']) {
      const x = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'failed' }] });
      await x.service.handlePayfyioEvent({ id: 'e', type, data: { paymentId: 'p', orderId: RENEWAL_ORDER } });
      expect(x.store.has(`payfyio:open:${RENEWAL_ORDER}`)).toBe(true);
      await expect(x.service.retryPayment('t1', 'u1')).resolves.toMatchObject({ success: true });

      const again = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, payments: [{ id: 'p2', orderId: RENEWAL_ORDER, status: 'needs_review' }] });
      await again.service.handlePayfyioEvent({ id: 'e', type, data: { paymentId: 'p', orderId: RENEWAL_ORDER } });
      await expect(again.service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'payfyio_payment_pending' } });
    }
  });

  it('keeps the order marker for 30 days, longer than a payment can stay in review', () => {
    expect((BillingService as any).PAYFYIO_MARKER_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  it('builds order ids Payfyio accepts, with real UUIDs', async () => {
    const id = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
    for (const debt of [renewalDebt, upgradeDebt]) {
      const w = world({ sub: { ...debt, id } });
      await w.service.createPayfyioDebtSession('t1', 'u1');
      const orderId = w.payfyio.createSessionToken.mock.calls[0][0].orderId;
      expect(orderId).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
      expect(orderId.length).toBe(debt === renewalDebt ? 47 : 56);
    }
  });

  it('offers nothing for a PAST_DUE subscription without a first failure date', async () => {
    const w = world({ sub: { status: 'PAST_DUE', firstFailureAt: null } });
    await expect(w.service.getPayfyioDebt('t1', 'u1')).resolves.toEqual({ payable: false });
    await expect(w.service.createPayfyioDebtSession('t1', 'u1')).rejects.toThrow();
    expect(w.payfyio.createSessionToken).not.toHaveBeenCalled();
  });

  it('a scheduled renewal is charged even while an unrelated checkout is open', async () => {
    const w = world({ marker: { orderId: 'inv1', at: Date.now() }, payments: [{ id: 'p', orderId: 'inv1', status: 'processing' }] });
    const r = await w.service.processRecurringCharges();
    expect(w.charges).toEqual([2000]);
    expect(r).toMatchObject({ succeeded: 1 });
    expect(w.payfyio.listPayments).not.toHaveBeenCalled();
  });

  it('a renewal that cannot be attempted raises an alert and leaves the subscription as it was', async () => {
    const w = world();
    w.stripe.getDefaultPaymentMethod.mockRejectedValueOnce(new Error('No such customer'));
    await expect(w.service.processRecurringCharges()).resolves.toMatchObject({ failed: 1 });
    expect(w.charges).toEqual([]);
    expect(w.state.sub).toMatchObject({ status: 'ACTIVE', retryCount: 0 });
    expect(w.alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'billing_renewal_not_attempted:sub-1', severity: 'warning' }),
    );
  });

  it('a charged renewal closes that alert', async () => {
    const w = world();
    await w.service.processRecurringCharges();
    expect(w.alerts.resolve).toHaveBeenCalledWith('billing_renewal_not_attempted:sub-1');
  });

  it('a second checkout does not hide a debt payment still in flight', async () => {
    const w = world({ sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: old() }, invoices: [openInvoice()] });
    w.payfyio.listPayments.mockImplementation(async (orderId: string) =>
      orderId === RENEWAL_ORDER ? [{ id: 'p', orderId, status: 'processing' }] : [],
    );
    await w.service.createPayfyioInvoiceSession('t1', 'u1', 'inv1');
    await expect(w.service.retryPayment('t1', 'u1')).rejects.toMatchObject({ response: { code: 'payfyio_payment_pending' } });
    await w.service.processRecurringCharges();
    expect(w.charges).toEqual([]);
  });

  it('the move to Free asks about the invoices it would charge', async () => {
    const w = world({ invoices: [openInvoice()], marker: { orderId: 'inv1', at: old() }, payments: [{ id: 'p', orderId: 'inv1', status: 'processing' }] });
    const owed = { invoices: [{ id: 'inv1', stripeInvoiceId: null, amount: 2500, currency: 'usd' }], renewal: 0 };
    await expect(w.service.settleOutstanding('t1', { ...w.state.sub, plan: PLANS.pro }, owed)).rejects.toMatchObject({
      response: { code: 'payfyio_payment_pending' },
    });
    expect(w.charges).toEqual([]);
  });

  it('with Payfyio disabled the card paths make no extra call at all', async () => {
    const opts = { enabled: false, sub: renewalDebt, marker: { orderId: RENEWAL_ORDER, at: Date.now() }, payments: [{ id: 'p', orderId: RENEWAL_ORDER, status: 'succeeded' }] };
    const cron = world(opts);
    await cron.service.processRecurringCharges();
    const pay = world(opts);
    await pay.service.retryPayment('t1', 'u1');
    const up = world({ ...opts, sub: {} });
    await up.service.changePlan('t1', 'u1', 'business');
    const free = world(opts);
    await free.service.settleOutstanding('t1', { ...free.state.sub, plan: PLANS.pro }, { invoices: [], renewal: 2000 });
    for (const x of [cron, pay, up, free]) {
      expect(x.redisClient.get).not.toHaveBeenCalled();
      expect(x.payfyio.listPayments).not.toHaveBeenCalled();
      expect(x.charges).toHaveLength(1);
    }
  });
});

// ── The webhook route ─────────────────────────────────────────────────────

describe('BillingController.handlePayfyioWebhook', () => {
  function build(opts: { enabled?: boolean; handlerThrows?: number; seen?: boolean } = {}) {
    setEnv(opts.enabled ?? true);
    const store = new Map<string, string>();
    if (opts.seen) store.set('payfyio:evt:evt_1', '1');
    const client = {
      get: jest.fn(async (k: string) => store.get(k) ?? null),
      set: jest.fn(async (k: string, v: string) => { store.set(k, v); return 'OK'; }),
    };
    const redis = { getClient: () => client, del: jest.fn(async (k: string) => void store.delete(k)) };
    let throws = opts.handlerThrows ?? 0;
    const billing = {
      alertStalePayfyioWebhook: jest.fn(async () => undefined),
      handlePayfyioEvent: jest.fn(async () => {
        if (throws > 0) {
          throws--;
          throw new Error('db down');
        }
        return 'settled';
      }),
    };
    const u = {} as any;
    const controller = new BillingController(billing as any, u, u, u, u, u, redis as any, u, new PayfyioService());
    const body = JSON.stringify(succeeded('inv1', '25.00', {}));
    const ev = JSON.parse(body);
    ev.id = 'evt_1';
    const raw = JSON.stringify(ev);
    const req = (sig = sign(raw, nowSec()), b = raw) => ({ rawBody: Buffer.from(b) }) as any;
    const res = () => {
      const r: any = { statusCode: 200 };
      r.status = (c: number) => ((r.statusCode = c), r);
      return r;
    };
    return { controller, billing, store, client, req, res, raw };
  }

  it('is not available when Payfyio is not configured', async () => {
    const { controller, billing, req, res, raw } = build({ enabled: false });
    const r = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec()), r);
    expect(r.statusCode).toBe(404);
    expect(billing.handlePayfyioEvent).not.toHaveBeenCalled();
  });

  it('refuses a tampered or stale signature with 400', async () => {
    const { controller, billing, req, res, raw } = build();
    const r1 = res();
    await controller.handlePayfyioWebhook(req(undefined, raw.replace('25.00', '2.50')), sign(raw, nowSec()), r1);
    const r2 = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec() - 600), r2);
    expect([r1.statusCode, r2.statusCode]).toEqual([400, 400]);
    expect(billing.handlePayfyioEvent).not.toHaveBeenCalled();
  });

  it('a validly signed but stale delivery is refused and alerted; a forged one is refused silently', async () => {
    const { controller, billing, req, res, raw } = build();
    const r1 = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec() - 600), r1);
    expect(r1.statusCode).toBe(400);
    expect(billing.alertStalePayfyioWebhook).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt_1' }));
    const r2 = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec() - 600, 'forged'), r2);
    const r3 = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec(), 'forged'), r3);
    expect([r2.statusCode, r3.statusCode]).toEqual([400, 400]);
    expect(billing.alertStalePayfyioWebhook).toHaveBeenCalledTimes(1);
    expect(billing.handlePayfyioEvent).not.toHaveBeenCalled();
  });

  it('handles a valid event, then remembers it; a duplicate is acknowledged without handling', async () => {
    const { controller, billing, store, req, res, raw } = build();
    const r = res();
    await expect(controller.handlePayfyioWebhook(req(), sign(raw, nowSec()), r)).resolves.toEqual({ received: true });
    expect(store.has('payfyio:evt:evt_1')).toBe(true);
    await expect(controller.handlePayfyioWebhook(req(), sign(raw, nowSec()), res())).resolves.toEqual({ received: true, duplicate: true });
    expect(billing.handlePayfyioEvent).toHaveBeenCalledTimes(1);
  });

  it('answers 500 on a handler error without remembering the event, so the retry is handled', async () => {
    const { controller, billing, store, client, req, res, raw } = build({ handlerThrows: 1 });
    const r = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec()), r);
    expect(r.statusCode).toBe(500);
    expect(client.set).not.toHaveBeenCalled();
    expect(store.has('payfyio:evt:evt_1')).toBe(false);
    const r2 = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec()), r2);
    expect(r2.statusCode).toBe(200);
    expect(billing.handlePayfyioEvent).toHaveBeenCalledTimes(2);
  });

  it('still handles the event when Redis is unavailable', async () => {
    const { controller, billing, client, req, res, raw } = build();
    client.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    client.set.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const r = res();
    await controller.handlePayfyioWebhook(req(), sign(raw, nowSec()), r);
    expect(r.statusCode).toBe(200);
    expect(billing.handlePayfyioEvent).toHaveBeenCalledTimes(1);
  });
});
