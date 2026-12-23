import { Logger } from '@nestjs/common';
import { BillingService } from './billing.service';
import {
  alreadyChargedForDue,
  billingCycleKey,
  billingDaysDueOn,
  nextBillingDateAfter,
  renewalDueDate,
} from './billing-cycle';
import { UNBACKED_PAID_SUBSCRIPTIONS_WHERE, listUnbackedPaidSubscriptions } from './billing-audit';
import { accountFrozenTemplate, paymentFailedTemplate } from '../email/templates/billing-payment.template';

/**
 * Cash-flow paths of prepaid billing: which renewals the daily job charges,
 * that a charge is never taken twice, what the processor's webhooks do to a
 * subscription, and the mail the owners get. In-memory fakes only.
 */

const DAY = 24 * 3600 * 1000;
const PLANS: Record<string, any> = {
  free: { id: 'pl-free', name: 'free', displayName: 'Free', priceMonthly: 0, features: null, stripePriceId: null },
  pro: { id: 'pl-pro', name: 'pro', displayName: 'Pro', priceMonthly: 2000, features: null, stripePriceId: 'price_pro' },
  business: { id: 'pl-biz', name: 'business', displayName: 'Business', priceMonthly: 10000, features: null, stripePriceId: 'price_biz' },
};
const planById = (id: string) => Object.values(PLANS).find((p: any) => p.id === id) ?? null;

interface Opts {
  plan?: string;
  sub?: Record<string, any>;
  /** What the processor does with a charge: succeed, decline, or ask for 3-D Secure. */
  charge?: 'ok' | 'declined' | 'auth_required' | 'requires_action';
  invoiceCreateFails?: boolean;
  frozen?: boolean;
}

function setup(o: Opts = {}) {
  const sub: any = {
    id: 'sub-1', teamId: 't1', planId: PLANS[o.plan ?? 'pro'].id, status: 'ACTIVE',
    stripeCustomerId: 'cus_1', stripeSubscriptionId: null, cancelAtPeriodEnd: false,
    currentPeriodStart: new Date(Date.now() - 30 * DAY), currentPeriodEnd: new Date(Date.now() + DAY),
    nextBillingDate: null, billingDayOfMonth: new Date().getDate(),
    pendingPlanId: null, pendingAmountDue: null, studentDiscountPercent: 0, retryCount: 0, lastRetryDate: null, firstFailureAt: null,
    ...o.sub,
  };
  const team: any = { id: 't1', name: 'Acme', accountStatus: o.frozen ? 'FROZEN' : 'ACTIVE' };
  const invoices: any[] = [];
  const full = () => ({ ...sub, plan: planById(sub.planId), team: { ...team } });
  let invoiceCreateFails = !!o.invoiceCreateFails;

  const prisma: any = {
    subscription: {
      findUnique: jest.fn(async (args: any) => (args.include || args.select?.plan ? full() : { ...sub })),
      findFirst: jest.fn(async ({ where }: any) => (where.stripeCustomerId === sub.stripeCustomerId ? { ...sub } : null)),
      findMany: jest.fn(async (args: any) => (args.select ? [] : [full()])),
      update: jest.fn(async ({ data }: any) => {
        for (const [k, v] of Object.entries(data)) {
          sub[k] = v && typeof v === 'object' && 'increment' in (v as any) ? sub[k] + (v as any).increment : v;
        }
        return sub;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.teamId && where.teamId !== sub.teamId) return { count: 0 };
        if (where.id && where.id !== sub.id) return { count: 0 };
        const sid = where.stripeSubscriptionId;
        if ((typeof sid === 'string' || sid === null) && sid !== sub.stripeSubscriptionId) return { count: 0 };
        Object.assign(sub, data);
        return { count: 1 };
      }),
      upsert: jest.fn(async ({ update }: any) => Object.assign(sub, update)),
    },
    plan: {
      findUnique: jest.fn(async ({ where }: any) => (where.name ? PLANS[where.name] ?? null : planById(where.id))),
      findFirst: jest.fn(async ({ where }: any) => Object.values(PLANS).find((p: any) => p.stripePriceId === where.stripePriceId) ?? null),
    },
    invoice: {
      findUnique: jest.fn(async ({ where }: any) => invoices.find((i) => i.stripeInvoiceId === where.stripeInvoiceId) ?? null),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      delete: jest.fn(async () => undefined),
      upsert: jest.fn(async ({ create }: any) => { invoices.push(create); return create; }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = invoices.filter(
          (i) => i.stripeInvoiceId === where.stripeInvoiceId && !(where.status?.not && i.status === where.status.not),
        );
        rows.forEach((i) => Object.assign(i, data));
        return { count: rows.length };
      }),
      create: jest.fn(async ({ data }: any) => {
        if (invoiceCreateFails) throw new Error('connection lost');
        const row = { id: `inv-${invoices.length + 1}`, ...data };
        invoices.push(row);
        return row;
      }),
      update: jest.fn(async ({ data }: any) => data),
    },
    team: {
      update: jest.fn(async ({ data }: any) => Object.assign(team, data)),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (where.accountStatus && where.accountStatus !== team.accountStatus) return { count: 0 };
        Object.assign(team, data);
        return { count: 1 };
      }),
      findUnique: jest.fn(async () => ({ ...team })),
    },
    teamMember: { findMany: jest.fn(async () => [{ user: { email: 'Owner@Acme.test' } }]) },
    user: { findUnique: jest.fn(async () => ({ id: 'u1', email: 'owner@acme.test' })) },
    systemSetting: {
      findUnique: jest.fn(async () => null),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      upsert: jest.fn(async () => undefined),
    },
  };

  const charges: any[] = [];
  const processor: any = {
    isEnabled: () => true,
    getDefaultPaymentMethod: jest.fn(async () => ({ id: 'pm_1' })),
    getOrCreateCustomer: jest.fn(async () => ({ id: 'cus_1' })),
    getSubscription: jest.fn(async () => ({ items: { data: [{ price: { id: 'price_pro' }, current_period_start: 1, current_period_end: 2 }] }, cancel_at_period_end: false })),
    createCheckoutSession: jest.fn(async () => ({ id: 'cs_1', url: 'https://checkout' })),
    createPaymentIntent: jest.fn(async (args: any) => {
      charges.push(args);
      if (o.charge === 'declined') throw Object.assign(new Error('Your card was declined.'), { code: 'card_declined' });
      if (o.charge === 'auth_required') {
        throw Object.assign(new Error('This payment requires authentication.'), { code: 'authentication_required' });
      }
      return { id: `pi_${charges.length}`, status: o.charge === 'requires_action' ? 'requires_action' : 'succeeded' };
    }),
  };

  const store = new Map<string, string>();
  const redis: any = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => { store.set(k, v); }),
    del: jest.fn(async (k: string) => { store.delete(k); }),
    getClient: () => ({
      set: jest.fn(async (k: string, v: string, ..._rest: unknown[]) => {
        if (store.has(k)) return null;
        store.set(k, v);
        return 'OK';
      }),
    }),
  };
  const email: any = {
    sendPaymentFailed: jest.fn(async () => ({})),
    sendAccountFrozen: jest.fn(async () => ({})),
  };
  const alerts: any = { raise: jest.fn(async () => undefined), resolve: jest.fn(async () => undefined) };
  const quickbooks: any = { recordSale: jest.fn(async () => undefined) };
  const realtime: any = { publish: jest.fn(async () => undefined) };

  const service = new BillingService(
    prisma, processor, realtime, redis, email, quickbooks, {} as any, undefined, undefined, alerts,
  ) as any;
  jest.spyOn(service, 'assertTeamOwner').mockResolvedValue(undefined);
  return {
    service, prisma, processor, sub, team, invoices, charges, store, email, alerts,
    setInvoiceCreateFails: (v: boolean) => { invoiceCreateFails = v; },
  };
}

beforeEach(() => {
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('billing calendar (#3: days 29-31)', () => {
  it('a billing day 29-31 is due on the last day of a shorter month', () => {
    expect(billingDaysDueOn(new Date(2027, 1, 28))).toEqual([28, 29, 30, 31]); // Feb 2027
    expect(billingDaysDueOn(new Date(2028, 1, 28))).toEqual([28]); // leap year: Feb 29 still to come
    expect(billingDaysDueOn(new Date(2028, 1, 29))).toEqual([29, 30, 31]);
    expect(billingDaysDueOn(new Date(2026, 10, 30))).toEqual([30, 31]); // Nov
    expect(billingDaysDueOn(new Date(2026, 11, 31))).toEqual([31]);
    expect(billingDaysDueOn(new Date(2026, 11, 17))).toEqual([17]);
  });

  it('the next billing date never skips a month', () => {
    const d = (y: number, m: number, day: number) => new Date(y, m, day, 10);
    expect(nextBillingDateAfter(d(2027, 0, 31), 31)).toEqual(d(2027, 1, 28));
    expect(nextBillingDateAfter(d(2027, 1, 28), 31)).toEqual(d(2027, 2, 31));
    expect(nextBillingDateAfter(d(2026, 10, 30), 31)).toEqual(d(2026, 11, 31));
    expect(nextBillingDateAfter(d(2026, 11, 15), 15)).toEqual(d(2027, 0, 15));
    // A catch-up charged after the due day: the next date is this month's billing day.
    expect(nextBillingDateAfter(d(2026, 11, 2), 30)).toEqual(d(2026, 11, 30));
  });

  it('due date, cycle and the already-charged rule', () => {
    const now = new Date(2026, 11, 17, 10);
    const missed = new Date(2026, 11, 15, 9);
    expect(renewalDueDate(missed, now)).toBe(missed);
    expect(renewalDueDate(new Date(2026, 10, 1), now)).toBe(now); // older than the catch-up window
    expect(renewalDueDate(new Date(2027, 0, 17), now)).toBe(now);
    expect(renewalDueDate(null, now)).toBe(now);
    expect(billingCycleKey(new Date(2026, 0, 5))).toBe('2026-01');
    expect(alreadyChargedForDue(new Date(2026, 11, 17, 8), now)).toBe(true);
    expect(alreadyChargedForDue(new Date(2026, 10, 17, 8), now)).toBe(false);
    expect(alreadyChargedForDue(null, now)).toBe(false);
  });
});

describe('the renewal job (#2 catch-up, #3, #5 idempotency)', () => {
  it('selects due days (29-31 on a short month), missed renewals within the window, and never processor or free subscriptions', async () => {
    const { service, prisma } = setup();
    await service.processRecurringCharges();
    const where = prisma.subscription.findMany.mock.calls.find((c: any[]) => c[0].where?.pendingPlanId === null)[0].where;
    expect(where).toMatchObject({
      status: 'ACTIVE',
      pendingPlanId: null,
      stripeSubscriptionId: null,
      plan: { priceMonthly: { gt: 0 } },
    });
    expect(where.OR[0]).toEqual({ billingDayOfMonth: { in: billingDaysDueOn(new Date()) } });
    expect(where.OR[1].billingDayOfMonth).toEqual({ not: null });
    expect(where.OR[1].nextBillingDate.lte).toBeInstanceOf(Date);
    expect(where.OR[1].nextBillingDate.gte.getTime()).toBeLessThan(where.OR[1].nextBillingDate.lte.getTime());
  });

  it('charges a renewal due today once, with an idempotency key per cycle and attempt', async () => {
    const { service, charges, sub, invoices } = setup();
    const res = await service.processRecurringCharges();
    expect(res).toMatchObject({ succeeded: 1, failed: 0 });
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ amount: 2000, idempotencyKey: `rec-sub-1-${billingCycleKey(new Date())}-r0` });
    expect(sub.status).toBe('ACTIVE');
    expect(sub.nextBillingDate.getTime()).toBeGreaterThan(Date.now());
    expect(invoices).toHaveLength(1);

    // The same day again (a second job, a restart): the period started today, so nothing is charged.
    await service.processRecurringCharges();
    expect(charges).toHaveLength(1);
  });

  it('never charges on the day of an upgrade made before the job ran', async () => {
    const { service, charges } = setup({ sub: { currentPeriodStart: new Date(), nextBillingDate: new Date(Date.now() + 30 * DAY) } });
    await service.processRecurringCharges();
    expect(charges).toHaveLength(0);
  });

  it('catches up a renewal missed two days ago, in that cycle, and moves to the next billing day', async () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 2, 10) });
    const missed = new Date(2026, 10, 30, 10);
    const { service, charges, sub } = setup({
      sub: { billingDayOfMonth: 30, nextBillingDate: missed, currentPeriodStart: new Date(2026, 9, 30, 10) },
    });
    await service.processRecurringCharges();
    expect(charges).toHaveLength(1);
    expect(charges[0].idempotencyKey).toBe('rec-sub-1-2026-11-r0');
    expect(sub.nextBillingDate).toEqual(new Date(2026, 11, 30, 10));
  });

  it('a database error after a succeeded charge is not a failed payment, and the next run records it without charging', async () => {
    const { service, charges, sub, alerts, store, invoices, setInvoiceCreateFails, prisma } = setup({ invoiceCreateFails: true });
    // The subscription write fails too: nothing of the charge reaches the database.
    prisma.subscription.update.mockRejectedValueOnce(new Error('db down'));
    const res = await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(res.status).toBe('failed');
    expect(charges).toHaveLength(1);
    expect(sub).toMatchObject({ status: 'ACTIVE', retryCount: 0, firstFailureAt: null });
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ severity: 'critical', kind: 'billing_charge_unrecorded:sub-1' }));
    expect([...store.values()]).toContain('pi_1');

    setInvoiceCreateFails(false);
    const again = await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(again.status).toBe('success');
    expect(charges).toHaveLength(1); // not charged twice
    expect(invoices).toEqual([expect.objectContaining({ stripeInvoiceId: 'pi_1', status: 'paid', amountPaid: 2000 })]);
    expect([...store.keys()].some((k) => k.startsWith('billing:charged:'))).toBe(false);
  });

  it('a succeeded retry of a past-due renewal makes the subscription ACTIVE again', async () => {
    const { service, sub } = setup({ sub: { status: 'PAST_DUE', retryCount: 1, firstFailureAt: new Date(Date.now() - DAY) } });
    await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(sub).toMatchObject({ status: 'ACTIVE', retryCount: 0, firstFailureAt: null });
  });
});

describe('customer mail on failure (#4)', () => {
  it('a declined renewal marks PAST_DUE and mails the owners once per attempt', async () => {
    const { service, sub, email } = setup({ charge: 'declined' });
    const res = await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(res.status).toBe('retry');
    expect(sub.status).toBe('PAST_DUE');
    expect(email.sendPaymentFailed).toHaveBeenCalledTimes(1);
    expect(email.sendPaymentFailed).toHaveBeenCalledWith(
      'owner@acme.test',
      expect.objectContaining({ teamName: 'Acme', planName: 'Pro', amount: '20.00 USD', actionRequired: false }),
    );

    // The next attempt is a new event: one more mail.
    await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(email.sendPaymentFailed).toHaveBeenCalledTimes(2);
  });

  it('the same failure event never mails twice', async () => {
    const { service, email } = setup();
    const input = { teamId: 't1', eventKey: 'x', amountCents: 2000, currency: 'usd', actionRequired: false };
    await service.notifyPaymentFailed(input);
    await service.notifyPaymentFailed(input);
    expect(email.sendPaymentFailed).toHaveBeenCalledTimes(1);
  });

  it.each(['auth_required', 'requires_action'] as const)('says action is needed when the bank asks to confirm (%s)', async (charge) => {
    const { service, email } = setup({ charge });
    await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(email.sendPaymentFailed).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ actionRequired: true }));
  });

  it('a mail error never breaks billing', async () => {
    const { service, sub, email } = setup({ charge: 'declined' });
    email.sendPaymentFailed.mockRejectedValue(new Error('smtp down'));
    await expect(service.chargeSubscription('t1', 'sub-1', new Date())).resolves.toMatchObject({ status: 'retry' });
    expect(sub.status).toBe('PAST_DUE');
  });

  it('freezing an overdue account mails the owners that it is frozen', async () => {
    const { service, prisma, email, team } = setup();
    prisma.subscription.findMany.mockImplementation(async (args: any) =>
      args.select ? [{ id: 'sub-1', teamId: 't1', firstFailureAt: new Date(Date.now() - 4 * DAY) }] : [],
    );
    await service.processRecurringCharges();
    expect(team.accountStatus).toBe('FROZEN');
    expect(email.sendAccountFrozen).toHaveBeenCalledWith('owner@acme.test', { teamName: 'Acme', planName: 'Pro' });
  });

  it('an unpaid first upgrade is dropped after three days: the organization stays on Free and nothing freezes', async () => {
    const { service, prisma, email, sub, team, charges } = setup({
      plan: 'free', frozen: true, sub: { status: 'PAST_DUE', pendingPlanId: 'pl-pro', pendingAmountDue: 2000, retryCount: 3, firstFailureAt: new Date(Date.now() - 4 * DAY) },
    });
    prisma.subscription.findMany.mockImplementation(async (args: any) =>
      args.where.pendingPlanId?.not === null ? [{ ...sub, plan: PLANS.free }] : [],
    );
    await service.processRecurringCharges();
    expect(sub).toMatchObject({ planId: 'pl-free', status: 'ACTIVE', pendingPlanId: null, pendingAmountDue: null, retryCount: 0, firstFailureAt: null });
    expect(team.accountStatus).toBe('ACTIVE'); // frozen earlier for the same reason
    expect(email.sendAccountFrozen).not.toHaveBeenCalled();
    expect(charges).toHaveLength(0);
    const freezing = prisma.subscription.findMany.mock.calls.map(([a]: any) => a).find((a: any) => a.where.team?.accountStatus === 'ACTIVE' && a.select);
    expect(freezing.where.NOT).toEqual({ pendingPlanId: { not: null }, plan: { priceMonthly: { lte: 0 } } });
  });

  it('keeps the upgrade when it was paid between the read and the write', async () => {
    const { service, prisma, sub, team } = setup({ plan: 'free', frozen: true, sub: { pendingPlanId: 'pl-pro', firstFailureAt: new Date(Date.now() - 4 * DAY) } });
    prisma.subscription.findMany.mockResolvedValue([{ ...sub, plan: PLANS.free }]);
    prisma.subscription.updateMany.mockResolvedValue({ count: 0 });
    await service.dropUnpaidUpgradesFromFree(new Date());
    expect(sub.pendingPlanId).toBe('pl-pro');
    expect(team.accountStatus).toBe('FROZEN');
  });

  it('the mail about an unpaid first upgrade does not threaten a freeze', async () => {
    const { service, email } = setup({ plan: 'free', charge: 'declined', sub: { pendingPlanId: 'pl-pro', pendingAmountDue: 2000, firstFailureAt: new Date() } });
    await service.chargeSubscription('t1', 'sub-1', new Date());
    expect(email.sendPaymentFailed).toHaveBeenCalledWith('owner@acme.test', expect.objectContaining({ firstUpgrade: true }));
    const html = paymentFailedTemplate({ teamName: 'Acme', planName: 'Free', amount: '20.00 USD', actionRequired: false, freezeOn: '2026-12-20', firstUpgrade: true, billingUrl: 'https://x' });
    expect(html).toContain('stays on the Free plan');
    expect(html).not.toContain('frozen');
  });

  it('the templates link to Billing and say what to do', () => {
    const failed = paymentFailedTemplate({
      teamName: 'A<b>', planName: 'Pro', amount: '20.00 USD', actionRequired: true, freezeOn: '2026-12-20', billingUrl: 'https://x/dashboard/billing',
    });
    expect(failed).toContain('Action needed');
    expect(failed).toContain('https://x/dashboard/billing');
    expect(failed).toContain('2026-12-20');
    expect(failed).not.toContain('A<b>');
    expect(accountFrozenTemplate({ teamName: 'Acme', planName: 'Pro', billingUrl: 'https://x/dashboard/billing' })).toContain('Pay now');
  });
});

describe('processor webhooks (#7, #8, #10, #20)', () => {
  it('invoice.paid ends the failure: unfreezes and clears the counters', async () => {
    const { service, sub, team } = setup({
      frozen: true,
      sub: { status: 'PAST_DUE', retryCount: 2, lastRetryDate: new Date(), firstFailureAt: new Date(Date.now() - 5 * DAY) },
    });
    await service.handleInvoicePaid({ id: 'in_1', customer: 'cus_1', amount_paid: 2000 });
    expect(team.accountStatus).toBe('ACTIVE');
    expect(sub).toMatchObject({ status: 'ACTIVE', retryCount: 0, lastRetryDate: null, firstFailureAt: null });
  });

  it.each([
    ['active', 'ACTIVE'],
    ['trialing', 'TRIALING'],
    ['past_due', 'PAST_DUE'],
    ['unpaid', 'PAST_DUE'],
    ['paused', 'PAST_DUE'],
    ['canceled', 'CANCELED'],
    ['incomplete', 'INCOMPLETE'],
    ['incomplete_expired', 'CANCELED'],
    ['something_new', 'PAST_DUE'],
    [undefined, 'PAST_DUE'],
  ])('subscription.updated status %s becomes %s, never ACTIVE by default', async (status, expected) => {
    const { service, sub, processor } = setup({ sub: { stripeSubscriptionId: 'sub_x', billingDayOfMonth: null } });
    const current = { id: 'sub_x', status, metadata: { teamId: 't1' }, items: { data: [] } };
    processor.getSubscription.mockResolvedValueOnce(current);
    await service.handleSubscriptionUpdated(current);
    expect(sub.status).toBe(expected);
  });

  it('subscription.updated applies the subscription as it is now, not a late snapshot', async () => {
    const { service, sub, processor } = setup({ sub: { stripeSubscriptionId: 'sub_x', billingDayOfMonth: null } });
    processor.getSubscription.mockResolvedValueOnce({
      id: 'sub_x', status: 'active', metadata: { teamId: 't1' }, items: { data: [{ price: { id: 'price_biz' } }] },
    });
    // The event is an older snapshot: past due, on Pro.
    await service.handleSubscriptionUpdated({
      id: 'sub_x', status: 'past_due', metadata: { teamId: 't1' }, items: { data: [{ price: { id: 'price_pro' } }] },
    });
    expect(processor.getSubscription).toHaveBeenCalledWith('sub_x');
    expect(sub).toMatchObject({ status: 'ACTIVE', planId: 'pl-biz' });
  });

  it('subscription.updated for a subscription the team has replaced is ignored', async () => {
    const { service, sub, processor, prisma } = setup({ plan: 'business', sub: { stripeSubscriptionId: 'sub_new', billingDayOfMonth: null } });
    await service.handleSubscriptionUpdated({ id: 'sub_old', status: 'canceled', metadata: { teamId: 't1' }, items: { data: [] } });
    expect(processor.getSubscription).not.toHaveBeenCalled();
    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    expect(sub).toMatchObject({ status: 'ACTIVE', planId: 'pl-biz', stripeSubscriptionId: 'sub_new' });
  });

  it('subscription.updated for an old processor subscription leaves a team on prepaid billing alone', async () => {
    const { service, sub, prisma } = setup({ sub: { stripeSubscriptionId: null, billingDayOfMonth: 5 } });
    await service.handleSubscriptionUpdated({ id: 'sub_old', status: 'unpaid', metadata: { teamId: 't1' }, items: { data: [] } });
    expect(prisma.subscription.upsert).not.toHaveBeenCalled();
    expect(sub.status).toBe('ACTIVE');
  });

  it('subscription.deleted for a team without a row does not throw (no endless processor retries)', async () => {
    const { service, prisma } = setup();
    prisma.subscription.findUnique.mockResolvedValueOnce(null);
    await expect(service.handleSubscriptionDeleted({ id: 'sub_x', metadata: { teamId: 'gone' } })).resolves.toBeUndefined();
    expect(prisma.subscription.update).not.toHaveBeenCalled();
    expect(prisma.subscription.updateMany).not.toHaveBeenCalled();
  });

  it('subscription.deleted of the current subscription moves the team to Free', async () => {
    const { service, sub } = setup({ plan: 'business', sub: { stripeSubscriptionId: 'sub_x', billingDayOfMonth: null } });
    await service.handleSubscriptionDeleted({ id: 'sub_x', metadata: { teamId: 't1' } });
    expect(sub).toMatchObject({ planId: 'pl-free', status: 'ACTIVE', stripeSubscriptionId: null });
  });

  it('a late subscription.deleted of a replaced subscription keeps the plan the team pays for', async () => {
    const { service, sub } = setup({ plan: 'business', sub: { stripeSubscriptionId: 'sub_new', billingDayOfMonth: null } });
    await service.handleSubscriptionDeleted({ id: 'sub_old', metadata: { teamId: 't1' } });
    expect(sub).toMatchObject({ planId: 'pl-biz', stripeSubscriptionId: 'sub_new' });
  });

  it('a late subscription.deleted keeps a team that moved to prepaid billing', async () => {
    const { service, sub } = setup({ plan: 'pro', sub: { stripeSubscriptionId: null, billingDayOfMonth: 5 } });
    await service.handleSubscriptionDeleted({ id: 'sub_old', metadata: { teamId: 't1' }, items: { data: [{ price: { id: 'price_pro' } }] } });
    expect(sub.planId).toBe('pl-pro');
  });

  it('without a stored id, subscription.deleted moves only a team whose plan is the deleted one', async () => {
    const pro = { id: 'sub_old', metadata: { teamId: 't1' }, items: { data: [{ price: { id: 'price_pro' } }] } };
    const other = setup({ plan: 'business', sub: { stripeSubscriptionId: null, billingDayOfMonth: null } });
    await other.service.handleSubscriptionDeleted(pro);
    expect(other.sub.planId).toBe('pl-biz');

    const same = setup({ plan: 'pro', sub: { stripeSubscriptionId: null, billingDayOfMonth: null } });
    await same.service.handleSubscriptionDeleted(pro);
    expect(same.sub.planId).toBe('pl-free');
  });

  it('a late invoice.payment_failed never undoes a payment', async () => {
    const { service, sub, invoices, email } = setup({ sub: { stripeSubscriptionId: 'sub_x', billingDayOfMonth: null } });
    await service.handleInvoicePaid({ id: 'in_5', customer: 'cus_1', amount_paid: 2000 });
    await service.handleInvoicePaymentFailed({ id: 'in_5', customer: 'cus_1', amount_due: 2000, attempt_count: 1 });
    expect(invoices).toEqual([expect.objectContaining({ stripeInvoiceId: 'in_5', status: 'paid' })]);
    expect(sub.firstFailureAt).toBeNull();
    expect(email.sendPaymentFailed).not.toHaveBeenCalled();
  });

  it('invoice.payment_failed marks a known open invoice unpaid and starts the failure clock', async () => {
    const { service, sub, invoices } = setup();
    invoices.push({ stripeInvoiceId: 'in_6', status: 'open' });
    await service.handleInvoicePaymentFailed({ id: 'in_6', customer: 'cus_1', amount_due: 2000, attempt_count: 1 });
    expect(invoices[0].status).toBe('unpaid');
    expect(sub.firstFailureAt).toBeInstanceOf(Date);
  });

  it('checkout.session.completed hands billing to the processor: no billing day, no failure state', async () => {
    const { service, sub, team } = setup({
      plan: 'free',
      frozen: true,
      sub: { billingDayOfMonth: 5, nextBillingDate: new Date(), pendingPlanId: 'pl-biz', pendingAmountDue: 5000, retryCount: 2, firstFailureAt: new Date() },
    });
    await service.handleCheckoutCompleted({ metadata: { teamId: 't1' }, subscription: 'sub_x', customer: 'cus_1' });
    expect(sub).toMatchObject({
      planId: 'pl-pro', stripeSubscriptionId: 'sub_x', billingDayOfMonth: null, nextBillingDate: null,
      pendingPlanId: null, pendingAmountDue: null, retryCount: 0, firstFailureAt: null,
    });
    expect(team.accountStatus).toBe('ACTIVE');
  });

  it('invoice.payment_failed mails the owners once per processor attempt', async () => {
    const { service, email } = setup();
    const inv = { id: 'in_9', customer: 'cus_1', amount_due: 2000, currency: 'usd', attempt_count: 1 };
    await service.handleInvoicePaymentFailed(inv);
    await service.handleInvoicePaymentFailed(inv);
    expect(email.sendPaymentFailed).toHaveBeenCalledTimes(1);
    await service.handleInvoicePaymentFailed({ ...inv, attempt_count: 2 });
    expect(email.sendPaymentFailed).toHaveBeenCalledTimes(2);
  });
});

describe('checkout refuses a second paid subscription (#10)', () => {
  const codeOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e: any) {
      return { status: e.getStatus?.(), ...(e.getResponse?.() ?? {}) };
    }
    throw new Error('expected a rejection');
  };

  it.each([
    ['a prepaid paid plan', { plan: PLANS.pro, status: 'ACTIVE', stripeSubscriptionId: null }],
    ['a processor subscription', { plan: PLANS.free, status: 'ACTIVE', stripeSubscriptionId: 'sub_x' }],
  ])('refuses with %s', async (_label, current) => {
    const { service, processor } = setup();
    jest.spyOn(service, 'getTeamSubscription').mockResolvedValue({ id: 'sub-1', stripeCustomerId: 'cus_1', ...current });
    expect(await codeOf(service.createCheckoutSession('t1', 'u1', 'business', 's', 'c'))).toMatchObject({ status: 409, code: 'already_subscribed' });
    expect(processor.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('lets a Free organization check out', async () => {
    const { service, processor } = setup({ plan: 'free' });
    jest.spyOn(service, 'getTeamSubscription').mockResolvedValue({ id: 'sub-1', stripeCustomerId: 'cus_1', plan: PLANS.free, status: 'ACTIVE', stripeSubscriptionId: null });
    await expect(service.createCheckoutSession('t1', 'u1', 'pro', 's', 'c')).resolves.toMatchObject({ url: 'https://checkout' });
    expect(processor.createCheckoutSession).toHaveBeenCalled();
  });
});

describe('a declined upgrade (#9)', () => {
  it('keeps a paid plan ACTIVE: no freeze clock, no pending retry', async () => {
    const { service, sub } = setup({ plan: 'pro', charge: 'declined' });
    await expect(service.changePlan('t1', 'u1', 'business')).rejects.toThrow(/still on Pro/);
    expect(sub).toMatchObject({ planId: 'pl-pro', status: 'ACTIVE', firstFailureAt: null, pendingPlanId: null, retryCount: 0 });
  });

  it('from Free keeps the existing pending-upgrade retry', async () => {
    const { service, sub } = setup({ plan: 'free', charge: 'declined', sub: { currentPeriodStart: null, currentPeriodEnd: null, billingDayOfMonth: null } });
    await expect(service.changePlan('t1', 'u1', 'pro')).rejects.toThrow(/Payment failed/);
    expect(sub).toMatchObject({ planId: 'pl-free', pendingPlanId: 'pl-pro', status: 'PAST_DUE' });
  });
});

describe('unbacked paid subscriptions (#1)', () => {
  it('lists ACTIVE paid rows with no billing day and no processor subscription, read-only', async () => {
    const findMany = jest.fn(async () => [
      { id: 's1', teamId: 't1', createdAt: new Date(0), team: { name: 'Acme' }, plan: { name: 'pro', priceMonthly: 2000 } },
    ]);
    const rows = await listUnbackedPaidSubscriptions({ subscription: { findMany } } as any);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: UNBACKED_PAID_SUBSCRIPTIONS_WHERE }));
    expect(UNBACKED_PAID_SUBSCRIPTIONS_WHERE).toEqual({
      status: 'ACTIVE', billingDayOfMonth: null, stripeSubscriptionId: null, plan: { priceMonthly: { gt: 0 } },
    });
    expect(rows).toEqual([{ subscriptionId: 's1', teamId: 't1', teamName: 'Acme', planName: 'pro', priceMonthly: 2000, createdAt: new Date(0) }]);
  });
});
