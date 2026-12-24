/**
 * The "All organizations" billing view: which billing page an address shows, and the totals
 * across organizations. Pure, so the money rules can be tested without the dashboard.
 * Amounts are in minor units (cents); different currencies are never added together.
 */

import { uiLocale } from '@/lib/format';

/** The invoices endpoint returns at most this many rows per organization. */
export const INVOICE_PAGE_LIMIT = 50;

/** Plan prices carry no currency of their own; they are charged in US dollars. */
export const PLAN_CURRENCY = 'usd';

/** Same statuses the server treats as owed. */
const UNPAID_STATUSES = ['open', 'unpaid', 'payment_failed'];
/** A draft was never issued and a void one was withdrawn: neither counts as invoiced. */
const NOT_INVOICED_STATUSES = ['draft', 'void'];

/** The top bar's choice means "several organizations at once". With one, it is just that one. */
export function showsAllOrganizations(viewTeamId: string, organizationCount: number): boolean {
  return viewTeamId === 'all' && organizationCount > 1;
}

/**
 * Query strings that belong to one organization's billing page: the add-card links and the
 * returns from checkout and payment providers.
 */
export function isBillingActionQuery(params: { get(key: string): string | null }): boolean {
  return ['addCard', 'success', 'canceled', 'paypal', 'payfyio', 'payfyio_status'].some(
    (key) => params.get(key) !== null,
  );
}

export type BillingEntry = 'summary' | 'organization' | 'wait';

/** What /dashboard/billing shows. Organization addresses never ask: they show their organization. */
export function billingEntry(input: {
  viewTeamId: string;
  activeTeamId: string;
  organizationCount: number;
  action: boolean;
}): BillingEntry {
  const { viewTeamId, activeTeamId, organizationCount, action } = input;
  if (action) return 'organization';
  // A picked organization becomes active a request later; showing the previous one's billing
  // meanwhile would be the wrong organization's money.
  if (viewTeamId !== 'all') return viewTeamId === activeTeamId ? 'organization' : 'wait';
  if (organizationCount === 0) return 'wait';
  return showsAllOrganizations(viewTeamId, organizationCount) ? 'summary' : 'organization';
}

export interface SummarySubscription {
  status?: string | null;
  accountStatus?: string | null;
  hasPaymentMethod?: boolean;
  stripeSubscriptionId?: string | null;
  pendingPlanId?: string | null;
  pendingAmountDue?: number | null;
  studentDiscountPercent?: number | null;
  plan?: { name?: string | null; displayName?: string | null; priceMonthly?: number | null } | null;
}

export interface SummaryInvoice {
  id: string;
  stripeInvoiceId?: string | null;
  amountDue: number;
  amountPaid: number;
  currency?: string | null;
  status: string;
  createdAt: string;
}

export type OrgBillingResult =
  | { state: 'loading' }
  | {
      state: 'ok';
      subscription: SummarySubscription;
      invoices: SummaryInvoice[];
      /** Grandfathered only: this period's project costs so far, in cents. */
      usage?: number;
    }
  | { state: 'no-access' }
  | { state: 'failed' };

/** The server's permission check answers 403; anything else is a load that can be retried. */
export function billingFailure(errors: unknown[]): OrgBillingResult {
  return errors.some((e) => (e as { status?: number } | null)?.status === 403)
    ? { state: 'no-access' }
    : { state: 'failed' };
}

export interface Money {
  currency: string;
  amount: number;
}

export interface CurrencyTotals {
  currency: string;
  /** Null for a currency no plan is priced in. */
  monthly: number | null;
  invoiced: number;
  paid: number;
  outstanding: number;
}

export interface SummaryRow<O> {
  organization: O;
  state: OrgBillingResult['state'];
  planLabel: string | null;
  outstanding: Money[];
  /** The part of `outstanding` that is usage on a Grandfathered plan, not on any invoice. */
  usage: number;
  /** Something the owner has to act on, on the organization's own page. */
  attention: 'suspended' | 'payment-failed' | 'no-payment-method' | null;
}

export interface BillingSummary<O> {
  totals: CurrencyTotals[];
  rows: SummaryRow<O>[];
  invoices: (SummaryInvoice & { organization: O })[];
  loaded: number;
  loading: number;
  failed: number;
  noAccess: number;
  /** Organizations whose invoice list was cut off by the server's page limit. */
  truncated: number;
  /** False while any organization the user may read is missing, in whole or in part. */
  complete: boolean;
  /** Usage on Grandfathered plans included in the USD outstanding total, in cents. */
  usage: number;
}

const currencyOf = (inv: SummaryInvoice) => (inv.currency || PLAN_CURRENCY).toLowerCase();
const statusOf = (inv: SummaryInvoice) => (inv.status || '').toLowerCase();
const isPaidPlan = (sub: SummarySubscription) =>
  (sub.plan?.priceMonthly ?? 0) > 0 && sub.plan?.name !== 'legacy';

function discounted(cents: number, percent: number | null | undefined): number {
  const pct = Math.min(Math.max(percent ?? 0, 0), 100);
  return Math.round((cents * (100 - pct)) / 100);
}

function monthlyCost(sub: SummarySubscription): number {
  return isPaidPlan(sub) ? discounted(sub.plan!.priceMonthly!, sub.studentDiscountPercent) : 0;
}

/**
 * A failed renewal leaves no invoice: the debt is the plan's own price, as the server counts it.
 * A pending upgrade has its own invoice, and so does a subscription the provider runs itself.
 */
function renewalDebt(sub: SummarySubscription): number {
  if (sub.status !== 'PAST_DUE' || sub.stripeSubscriptionId) return 0;
  if (sub.pendingPlanId && (sub.pendingAmountDue ?? 0) > 0) return 0;
  return monthlyCost(sub);
}

/** Grandfathered organizations are not invoiced: what they owe is shown from their project costs. */
export const isGrandfathered = (sub: SummarySubscription) => sub.plan?.name === 'legacy';

/** The billing page's label rule: the internal legacy plan reads "Grandfathered". */
function planLabel(sub: SummarySubscription): string {
  return sub.plan?.name === 'legacy' ? 'Grandfathered' : sub.plan?.displayName || 'No Plan';
}

function attention(sub: SummarySubscription): SummaryRow<unknown>['attention'] {
  if (sub.accountStatus === 'FROZEN') return 'suspended';
  if (sub.status === 'PAST_DUE' && isPaidPlan(sub)) return 'payment-failed';
  if (isPaidPlan(sub) && sub.hasPaymentMethod === false) return 'no-payment-method';
  return null;
}

export function summarizeBilling<O extends { id: string }>(
  organizations: O[],
  results: Record<string, OrgBillingResult | undefined>,
): BillingSummary<O> {
  const totals = new Map<string, CurrencyTotals>();
  const total = (currency: string) => {
    let t = totals.get(currency);
    if (!t) {
      t = { currency, monthly: currency === PLAN_CURRENCY ? 0 : null, invoiced: 0, paid: 0, outstanding: 0 };
      totals.set(currency, t);
    }
    return t;
  };
  const invoices: BillingSummary<O>['invoices'] = [];
  const count = { loaded: 0, loading: 0, failed: 0, noAccess: 0, truncated: 0 };

  let usageTotal = 0;

  const rows = organizations.map((organization): SummaryRow<O> => {
    const result = results[organization.id] ?? { state: 'loading' };
    if (result.state !== 'ok') {
      if (result.state === 'loading') count.loading++;
      else if (result.state === 'failed') count.failed++;
      else count.noAccess++;
      return { organization, state: result.state, planLabel: null, outstanding: [], usage: 0, attention: null };
    }
    count.loaded++;
    if (result.invoices.length >= INVOICE_PAGE_LIMIT) count.truncated++;

    const owed = new Map<string, number>();
    const owe = (currency: string, amount: number) => {
      if (amount <= 0) return;
      owed.set(currency, (owed.get(currency) ?? 0) + amount);
      total(currency).outstanding += amount;
    };

    const plans = total(PLAN_CURRENCY);
    plans.monthly = (plans.monthly ?? 0) + monthlyCost(result.subscription);

    for (const inv of result.invoices) {
      invoices.push({ ...inv, organization });
      const status = statusOf(inv);
      if (NOT_INVOICED_STATUSES.includes(status)) continue;
      const t = total(currencyOf(inv));
      t.invoiced += inv.amountDue || 0;
      t.paid += inv.amountPaid || 0;
      if (UNPAID_STATUSES.includes(status)) owe(currencyOf(inv), inv.amountDue - inv.amountPaid);
    }
    owe(PLAN_CURRENCY, renewalDebt(result.subscription));
    const usage = isGrandfathered(result.subscription) ? Math.max(result.usage ?? 0, 0) : 0;
    owe(PLAN_CURRENCY, usage);
    usageTotal += usage;

    return {
      organization,
      state: 'ok',
      planLabel: planLabel(result.subscription),
      outstanding: Array.from(owed, ([currency, amount]) => ({ currency, amount })).sort(byCurrency),
      usage,
      attention: attention(result.subscription),
    };
  });

  invoices.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return {
    totals: Array.from(totals.values()).sort(byCurrency),
    rows,
    invoices,
    ...count,
    usage: usageTotal,
    complete: count.loading === 0 && count.failed === 0 && count.truncated === 0,
  };
}

/** The plan currency first, the rest alphabetically. */
function byCurrency(a: { currency: string }, b: { currency: string }): number {
  if (a.currency === b.currency) return 0;
  if (a.currency === PLAN_CURRENCY) return -1;
  if (b.currency === PLAN_CURRENCY) return 1;
  return a.currency.localeCompare(b.currency);
}

/** An amount in minor units, written the way the interface language does it. The currency is the amount's own. */
export function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat(uiLocale(), {
    style: 'currency',
    currency: (currency || PLAN_CURRENCY).toUpperCase(),
  }).format((cents || 0) / 100);
}

const INVOICE_STATUSES = ['paid', 'payment_failed', 'uncollectible', 'unpaid', 'open', 'draft', 'void'] as const;

/** The label of an invoice status, a key of `billing.invoiceStatus`; null for a status the catalog has no word for. */
export function invoiceStatusKey(status: string): (typeof INVOICE_STATUSES)[number] | 'unknown' | null {
  if (!status) return 'unknown';
  return INVOICE_STATUSES.find((known) => known === status.toLowerCase()) ?? null;
}
