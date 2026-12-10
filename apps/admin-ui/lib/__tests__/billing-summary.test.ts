import { describe, expect, it } from 'vitest';
import {
  INVOICE_PAGE_LIMIT,
  billingEntry,
  billingFailure,
  isBillingActionQuery,
  summarizeBilling,
  type OrgBillingResult,
  type SummaryInvoice,
  type SummarySubscription,
} from '@/lib/billing-summary';

const orgs = [{ id: 'a' }, { id: 'b' }];

const invoice = (id: string, over: Partial<SummaryInvoice> = {}): SummaryInvoice => ({
  id,
  amountDue: 1000,
  amountPaid: 1000,
  currency: 'usd',
  status: 'paid',
  createdAt: '2026-01-01T00:00:00Z',
  ...over,
});

const ok = (invoices: SummaryInvoice[] = [], subscription: SummarySubscription = {}): OrgBillingResult => ({
  state: 'ok',
  subscription: { status: 'ACTIVE', plan: { name: 'pro', displayName: 'Pro', priceMonthly: 2500 }, ...subscription },
  invoices,
});

describe('summarizeBilling', () => {
  it('adds up organizations and lists invoices newest first with their organization', () => {
    const s = summarizeBilling(orgs, {
      a: ok([invoice('old')]),
      b: ok([invoice('new', { createdAt: '2026-02-01T00:00:00Z', status: 'open', amountDue: 500, amountPaid: 0 })]),
    });
    expect(s.totals).toEqual([{ currency: 'usd', monthly: 5000, invoiced: 1500, paid: 1000, outstanding: 500 }]);
    expect(s.invoices.map((i) => [i.id, i.organization.id])).toEqual([['new', 'b'], ['old', 'a']]);
    expect(s.rows[1].outstanding).toEqual([{ currency: 'usd', amount: 500 }]);
    expect(s.complete).toBe(true);
  });

  it('never adds different currencies together', () => {
    const s = summarizeBilling(orgs, {
      a: ok([invoice('1')]),
      b: ok([invoice('2', { currency: 'EUR', status: 'unpaid', amountDue: 700, amountPaid: 0 })]),
    });
    expect(s.totals).toEqual([
      { currency: 'usd', monthly: 5000, invoiced: 1000, paid: 1000, outstanding: 0 },
      { currency: 'eur', monthly: null, invoiced: 700, paid: 0, outstanding: 700 },
    ]);
  });

  it('leaves an organization without billing access out of the totals', () => {
    const s = summarizeBilling(orgs, { a: ok([invoice('1')]), b: { state: 'no-access' } });
    expect(s.totals[0]).toMatchObject({ monthly: 2500, invoiced: 1000 });
    expect(s.rows[1]).toMatchObject({ state: 'no-access', planLabel: null, outstanding: [] });
    expect(s.noAccess).toBe(1);
    expect(s.complete).toBe(true);
  });

  it('marks the totals incomplete when a load failed or is still running', () => {
    const failed = summarizeBilling(orgs, { a: ok(), b: { state: 'failed' } });
    expect(failed).toMatchObject({ failed: 1, complete: false });
    expect(failed.rows[1].state).toBe('failed');
    expect(summarizeBilling(orgs, { a: ok() })).toMatchObject({ loading: 1, complete: false });
  });

  it('marks the totals incomplete when an invoice list hit the server page limit', () => {
    const many = Array.from({ length: INVOICE_PAGE_LIMIT }, (_, i) => invoice(String(i)));
    expect(summarizeBilling([{ id: 'a' }], { a: ok(many) })).toMatchObject({ truncated: 1, complete: false });
  });

  it('does not count drafts or void invoices', () => {
    const s = summarizeBilling([{ id: 'a' }], {
      a: ok([invoice('d', { status: 'draft', amountPaid: 0 }), invoice('v', { status: 'void', amountPaid: 0 })]),
    });
    expect(s.totals[0]).toMatchObject({ invoiced: 0, paid: 0, outstanding: 0 });
    expect(s.invoices).toHaveLength(2);
  });

  it('counts a failed renewal that has no invoice, once', () => {
    const run = (over: SummarySubscription) => summarizeBilling([{ id: 'a' }], { a: ok([], over) });
    expect(run({ status: 'PAST_DUE', studentDiscountPercent: 50 }).totals[0].outstanding).toBe(1250);
    expect(run({ status: 'PAST_DUE', stripeSubscriptionId: 'sub' }).totals[0].outstanding).toBe(0);
    expect(run({ status: 'PAST_DUE', pendingPlanId: 'p', pendingAmountDue: 900 }).totals[0].outstanding).toBe(0);
  });

  it('shows the legacy plan as Grandfathered with no monthly cost', () => {
    const s = summarizeBilling([{ id: 'a' }], {
      a: ok([], { plan: { name: 'legacy', displayName: 'Legacy', priceMonthly: 0 } }),
    });
    expect(s.rows[0].planLabel).toBe('Grandfathered');
    expect(s.totals[0].monthly).toBe(0);
  });
});

describe('billingFailure', () => {
  it('treats 403 as no access and everything else as a failed load', () => {
    expect(billingFailure([null, { status: 403 }])).toEqual({ state: 'no-access' });
    expect(billingFailure([{ status: 500 }, null])).toEqual({ state: 'failed' });
    expect(billingFailure([null, null])).toEqual({ state: 'failed' });
  });
});

describe('billingEntry', () => {
  const base = { viewTeamId: 'all', activeTeamId: 'a', organizationCount: 2, action: false };

  it('shows the summary only for All organizations with more than one', () => {
    expect(billingEntry(base)).toBe('summary');
    expect(billingEntry({ ...base, organizationCount: 1 })).toBe('organization');
    expect(billingEntry({ ...base, organizationCount: 0 })).toBe('wait');
    expect(billingEntry({ ...base, viewTeamId: 'a' })).toBe('organization');
  });

  it('waits until a picked organization is the active one', () => {
    expect(billingEntry({ ...base, viewTeamId: 'b' })).toBe('wait');
  });

  it('keeps card and payment-return links on the organization page', () => {
    expect(billingEntry({ ...base, action: true })).toBe('organization');
    for (const q of ['addCard=1', 'success=true', 'canceled=true', 'paypal=return', 'payfyio_status=paid']) {
      expect(isBillingActionQuery(new URLSearchParams(q))).toBe(true);
    }
    expect(isBillingActionQuery(new URLSearchParams('feedback=compose'))).toBe(false);
  });
});

describe('Grandfathered organizations', () => {
  const legacy: SummarySubscription = { plan: { name: 'legacy', displayName: 'Legacy', priceMonthly: 0 } };

  it('shows this period\'s project costs as outstanding and says how much of it that is', () => {
    const s = summarizeBilling(orgs, {
      a: { ...ok([], legacy), state: 'ok', usage: 1234 } as OrgBillingResult,
      b: ok([invoice('i', { status: 'open', amountDue: 100, amountPaid: 0 })]),
    });
    expect(s.rows[0].outstanding).toEqual([{ currency: 'usd', amount: 1234 }]);
    expect(s.rows[0].usage).toBe(1234);
    expect(s.rows[1].usage).toBe(0);
    expect(s.totals[0].outstanding).toBe(1334);
    expect(s.totals[0].invoiced).toBe(100);
    expect(s.usage).toBe(1234);
  });

  it('adds no usage to a plan that is billed', () => {
    const s = summarizeBilling([orgs[0]], { a: { ...ok(), usage: 999 } as OrgBillingResult });
    expect(s.rows[0].outstanding).toEqual([]);
    expect(s.usage).toBe(0);
  });
});
