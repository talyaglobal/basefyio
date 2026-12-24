import { createElement as h, Fragment, type ReactNode } from 'react';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTinyDom, mount, press, submit, textOf, type TinyElement } from './support/tiny-dom';
import billing from '../../messages/en/billing.json';
import common from '../../messages/en/common.json';
import errors from '../../messages/en/errors.json';
import usageMeter from '../../messages/en/usageMeter.json';
import { serverErrorLoader } from '@/lib/i18n/server-errors';

installTinyDom();

/**
 * The real billing page, mounted with the English catalog and an API that answers from this file.
 * What a customer reads is compared as whole sentences, so a changed word or a value in the wrong
 * place fails; on the card path the order of the calls and the options handed to Stripe are checked.
 */
const world = vi.hoisted(() => ({
  toasts: [] as string[],
  query: '',
  path: '/dashboard/org/abc/billing',
  viewTeamId: 'team',
  elements: [] as { locale?: string }[],
  placeholders: [] as (string | undefined)[],
  confirmCardSetup: undefined as unknown as import('vitest').Mock<(...args: any[]) => any>,
  confirmDialog: undefined as unknown as import('vitest').Mock<(...args: any[]) => any>,
  billing: {} as Record<string, (...args: any[]) => any>,
}));

vi.mock('sonner', () => {
  const say = (kind: string) => (text: string) => void world.toasts.push(`${kind}: ${text}`);
  return { toast: { success: say('success'), error: say('error'), info: say('info') } };
});
vi.mock('next/navigation', () => {
  const router = { replace: () => {}, push: () => {} };
  let params = new URLSearchParams('');
  return {
    useRouter: () => router,
    usePathname: () => world.path,
    useSearchParams: () => (params.toString() === world.query ? params : (params = new URLSearchParams(world.query))),
  };
});
vi.mock('@/lib/dashboard-context', () => {
  const teams = [{ id: 'team', publicId: 'abc' }];
  const features = { organizations_ui: true };
  return {
    orgPath: () => '/dashboard/org/abc/billing',
    useDashboard: () => ({ activeTeamId: 'team', viewTeamId: world.viewTeamId, setViewTeamId: () => {}, teams, features, featuresLoaded: true, refreshKey: 0 }),
  };
});
vi.mock('@/lib/api', () => ({
  api: {
    platformStatus: { availability: async () => ({ monthAvailabilityPct: 99.694, statusUrl: 'https://status.example' }) },
    billing: new Proxy({}, { get: (_t, name: string) => (...args: unknown[]) => world.billing[name](...args) }),
  },
}));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: vi.fn(async () => ({})) }));
vi.mock('@stripe/react-stripe-js', () => {
  const field = (options?: { placeholder?: string }) => void world.placeholders.push(options?.placeholder);
  return {
    Elements: ({ options, children }: { options: { locale?: string }; children: ReactNode }) => {
      world.elements.push(options);
      return children;
    },
    CardNumberElement: ({ options }: any) => (field(options), null),
    CardExpiryElement: ({ options }: any) => (field(options), null),
    CardCvcElement: ({ options }: any) => (field(options), null),
    useStripe: () => ({ confirmCardSetup: world.confirmCardSetup }),
    useElements: () => ({ getElement: () => 'number-element' }),
  };
});
// Radix draws dialogs into a portal; here an open one stands where it is written.
vi.mock('@/components/ui/dialog', () => {
  const plain = ({ children }: { children: ReactNode }) => h(Fragment, null, children);
  return {
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? h('dialog', null, children) : null),
    DialogContent: plain, DialogHeader: plain, DialogDescription: plain,
    DialogTitle: ({ children }: { children: ReactNode }) => h('h2', null, children, ' | '),
  };
});
vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: (options: unknown) => world.confirmDialog(options) }));
vi.mock('@/components/ui/form-select', () => ({ FormSelect: () => null }));
vi.mock('@/components/organization-chooser', () => ({ OrganizationChooser: () => null }));
vi.mock('@/components/functions/functions-usage-card', () => ({ FunctionsUsageCard: () => null }));
vi.mock('@/components/project-costs-panel', () => ({ ProjectCostsPanel: () => null }));

const plan = (name: string, displayName: string, priceMonthly: number, more = {}) => ({
  id: name, name, displayName, priceMonthly, maxProjects: 2, maxStorageBytes: String(1024 ** 3), maxTeamMembers: 2, maxDbSizeBytes: String(1024 ** 3),
  maxApiRequests: 50_000, maxBandwidthBytes: String(1024 ** 3), maxMau: 50_000, dedicatedDb: false, dedicatedStorage: false, features: null, ...more,
});
const free = plan('free', 'Free', 0);
const pro = plan('pro', 'Pro', 2000, { maxProjects: 10, maxApiRequests: 1_000_000, features: { dailyBackups: true } });
const scale = plan('scale', 'Scale', 100_000, { maxProjects: 1000, maxMau: null, maxStorageBytes: null });
const card = { id: 'pm_1', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030, isDefault: true };
const owned = { methods: [card], cardRequired: true, lastCardRemovable: true, lastCardReason: null };
const invoice = (id: string, more = {}) => ({
  id, stripeInvoiceId: id, amountDue: 2500, amountPaid: 2500, currency: 'usd', status: 'paid', invoiceUrl: null, invoicePdf: null,
  periodStart: '2026-11-15T12:00:00Z', periodEnd: '2026-12-15T12:00:00Z', createdAt: '2026-11-15T12:00:00Z', ...more,
});

function answer(over: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    plans: [free, pro, scale],
    subscription: { id: 's', status: 'ACTIVE', plan: pro, cancelAtPeriodEnd: false, accountStatus: 'ACTIVE', canManage: true },
    usage: null, invoices: [], account: null, projectCosts: null, limits: null,
    paymentMethod: card, paymentMethods: owned,
    paypalConfig: { enabled: false }, payfyioConfig: { enabled: false }, payfyioDebt: { payable: false },
    ...over,
  };
  world.billing = Object.fromEntries(
    Object.entries(answers).map(([name, value]) => [name, vi.fn(typeof value === 'function' ? (value as () => unknown) : async () => value)]),
  );
}

let open: { unmount: () => Promise<void> } | undefined;
async function page(locale: AnyLocaleCode = 'en'): Promise<TinyElement> {
  const { default: BillingPage } = await import('@/app/dashboard/billing/page');
  const view = await mount(
    h(NextIntlClientProvider, { locale, timeZone: 'UTC', messages: { billing, common, errors, usageMeter } as never, children: h(BillingPage) }),
  );
  open = view;
  return view.container;
}
const dialog = (root: TinyElement) => {
  const found = root.all('dialog');
  expect(found.length).toBe(1);
  return found[0];
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_x');
  Object.assign(world, { toasts: [], query: '', path: '/dashboard/org/abc/billing', viewTeamId: 'team', elements: [], placeholders: [] });
  world.confirmCardSetup = vi.fn(async () => ({ setupIntent: { payment_method: 'pm_new' } }));
  world.confirmDialog = vi.fn(async () => true);
  answer();
});
afterEach(async () => {
  await open?.unmount();
  open = undefined;
  vi.unstubAllEnvs();
});

describe('the plan and its alerts', () => {
  it('shows the current plan, the plan cards and their prices', async () => {
    const text = textOf(await page());
    expect(text).toContain('Platform availability this month: 99.69% · status page');
    expect(text).toContain('Current PlanPro$20.00/moCancel SubscriptionDaily Backups');
    expect(text).toContain('Free$0.00/mo2 projects1.0 GB storage2 team members1.0 GB database50,000 API req/mo1.0 GB bandwidth/mo50,000 monthly active usersDowngrade to Free');
    expect(text).toContain('Pro' + 'Current$20.00/mo10 projects');
    expect(text).toContain('1,000,000 API req/mo');
    expect(text).toContain('Scale$1,000.00/mo1000 projectsUnlimited storage');
    expect(text).toContain('Unlimited monthly active usersUpgrade');
    expect(text).toContain('Need limits beyond Scale? Request an Enterprise assessment: tell us what you run and we quote the difference.');
  });

  it('offers to reload while the organization is being switched', async () => {
    Object.assign(world, { path: '/dashboard/billing', viewTeamId: 'other' });
    expect(textOf(await page())).toContain('Reload billing');
    expect(world.billing.subscription).not.toHaveBeenCalled();
  });

  it('says what is wrong when a payment failed and when the account is frozen', async () => {
    const failed = { id: 's', status: 'PAST_DUE', plan: pro, accountStatus: 'ACTIVE', retryCount: 2, canManage: true };
    answer({ subscription: failed });
    expect(textOf(await page())).toContain(
      'Payment FailedYour last payment attempt failed. Please update your payment method to avoid service interruption.Retry attempt 2/3. Account will be suspended after 3 failed attempts.Pay nowUpdate Payment Method',
    );
    await open!.unmount();
    answer({ subscription: { ...failed, accountStatus: 'FROZEN', retryCount: 3 } });
    expect(textOf(await page())).toContain('Failed payment attempts: 3/3Retry with saved cardUpdate Payment Method & Retry');
  });

  it('tells a role that may not view billing so, with no plan and no card form (#633)', async () => {
    const refused = async () => { throw Object.assign(new Error('refused'), { status: 403 }); };
    answer({ subscription: refused, usage: refused, invoices: refused, account: refused, paymentMethod: refused, projectCosts: refused, paymentMethods: refused, limits: refused });
    const text = textOf(await page());
    expect(text).toContain('Your role cannot view billing for this organization.');
    expect(text).not.toContain('Add card');
    expect(text).not.toContain('No Plan');
    expect(text).not.toContain('could not be loaded');
  });

  it('names the plan and the date of a scheduled move', async () => {
    answer({ subscription: { id: 's', status: 'ACTIVE', plan: pro, cancelAtPeriodEnd: true, currentPeriodEnd: '2027-01-15T12:00:00Z' } });
    expect(textOf(await page())).toContain('Moves to Free on Jan 15, 2027Resume Subscription');
  });

  it('tells of each limit that is used up', async () => {
    const metric = (name: string, label: string, level: string, percent: number, blocking = false) => ({ metric: name, label, level, percent, blocking, mode: 'enforce' });
    answer({
      limits: { exempt: false, metrics: [metric('mau', 'Monthly active users', 'warning', 85), metric('egress', 'Egress this month', 'limit', 104), metric('db_size', 'Database size', 'over_grace', 1200, true)] },
    });
    const text = textOf(await page());
    expect(text).toContain('Monthly active users: 85% of the plan limit. Nothing is refused yet.');
    expect(text).toContain('Egress this month: 104% of the plan limit. You are inside the 10% grace; past it, this limit is enforced.');
    expect(text).toContain('Database size: 1200% of the plan limit. Writes that add data are refused (HTTP 402); reading and deleting still work.');
  });
});

describe('the card form', () => {
  it('is framed in English and gives Stripe the language it had before', async () => {
    const root = await page();
    await press(root, 'Add card');
    expect(textOf(dialog(root))).toBe(
      'Add a card | Enter your card details. Your card will be securely saved for future billing.Card numberExpiration dateSecurity codeMake this my default cardCancelSave Card',
    );
    expect(world.elements.at(-1)).toEqual({ locale: 'en' });
    expect(world.placeholders.slice(-3)).toEqual(['1234 1234 1234 1234', undefined, 'CVC']);
  });

  it.each<[AnyLocaleCode, string]>([['tr', 'tr'], ['pt-BR', 'pt-BR'], ['zh-Hans', 'zh'], ['hi', 'en'], ['ar', 'ar']])('%s opens the card fields in %s', async (locale, stripe) => {
    world.query = 'addCard=1';
    await page(locale);
    expect(world.elements.at(-1)).toEqual({ locale: stripe });
  });

  it('says so when the installation has no Stripe key', async () => {
    vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', '');
    world.query = 'addCard=1';
    expect(textOf(dialog(await page()))).toContain('Stripe is not configured. Please set NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY.');
    expect(world.elements).toEqual([]);
  });

  it('confirms the setup intent, saves the card and says so', async () => {
    answer({ paymentMethod: null, paymentMethods: { ...owned, methods: [] }, createSetupIntent: { clientSecret: 'seti_1' }, attachPaymentMethod: { success: true } });
    world.query = 'addCard=1';
    const root = await page();
    expect(textOf(root)).toContain('No card on file. Your plan needs a card; add one to keep it active.');
    expect(textOf(dialog(root))).toContain('Add Payment Method | ');
    await submit(dialog(root).all('form')[0]);
    expect(world.confirmCardSetup.mock.calls).toEqual([['seti_1', { payment_method: { card: 'number-element' } }]]);
    expect(world.billing.attachPaymentMethod).toHaveBeenCalledWith('team', 'pm_new', true);
    expect(world.toasts).toEqual(['success: Payment method added']);
    expect(root.all('dialog')).toEqual([]);
  });

  it('retries the payment of a frozen account with the new card', async () => {
    answer({
      subscription: { id: 's', status: 'PAST_DUE', plan: pro, accountStatus: 'FROZEN' },
      createSetupIntent: { clientSecret: 'seti_1' }, attachPaymentMethod: { success: true }, retryPayment: { success: true },
    });
    world.query = 'addCard=1';
    await submit(dialog(await page()).all('form')[0]);
    expect(world.billing.retryPayment).toHaveBeenCalledWith('team', 'pm_new');
    expect(world.toasts).toEqual(['info: Payment method updated. Retrying payment...', 'success: Payment successful! Your account is now active.']);
  });

  it("shows Stripe's own reason for a declined card, and asks for a stale intent once more", async () => {
    answer({ createSetupIntent: { clientSecret: 'seti_1' } });
    world.query = 'addCard=1';
    const root = await page();
    world.confirmCardSetup.mockResolvedValue({ error: { code: 'card_declined', message: 'Your card was declined.' } });
    await submit(dialog(root).all('form')[0]);
    expect(textOf(dialog(root))).toContain('Your card was declined.');
    expect(world.confirmCardSetup).toHaveBeenCalledTimes(1);

    world.confirmCardSetup.mockResolvedValue({ error: { message: 'No such setupintent: seti_1' } });
    await submit(dialog(root).all('form')[0]);
    expect(textOf(dialog(root))).toContain('We could not start the card setup. Please refresh the page and try again.');
    expect(textOf(dialog(root))).not.toContain('seti_1');
    expect(world.confirmCardSetup).toHaveBeenCalledTimes(3);
  });

  it('shows what the server wrote, and a sentence of its own when the server wrote nothing', async () => {
    const attach = vi.fn(async () => { throw Object.assign(new Error('This card is already saved.'), { status: 409 }); });
    answer({ createSetupIntent: { clientSecret: 'seti_1' }, attachPaymentMethod: attach });
    world.query = 'addCard=1';
    const root = await page();
    await submit(dialog(root).all('form')[0]);
    expect(textOf(dialog(root))).toContain('This card is already saved.');
    attach.mockRejectedValue(new Error(''));
    await submit(dialog(root).all('form')[0]);
    expect(textOf(dialog(root))).toContain('Failed to save card');
  });
});

describe('saved cards', () => {
  it('lists them and asks before one is removed', async () => {
    answer({ paymentMethods: { ...owned, methods: [card, { ...card, id: 'pm_2', last4: '1881', isDefault: false }] }, removePaymentMethod: { success: true } });
    const root = await page();
    expect(textOf(root)).toContain('VISA •••• 4242DefaultExpires 4/2030RemoveVISA •••• 1881Expires 4/2030Make defaultRemove');
    await press(root, 'Remove');
    expect(world.confirmDialog).toHaveBeenCalledWith({ title: 'Remove card', description: 'Remove this card from your account?', confirmText: 'Remove', destructive: true });
    expect(world.billing.removePaymentMethod).toHaveBeenCalledWith('team', 'pm_1');
    expect(world.toasts).toEqual(['success: Card removed']);
  });

  it.each([
    [true, 'The Pro plan needs a card. Add another card before you remove this one.'],
    [false, 'There is still something to pay. Pay it before you remove this card.'],
  ])('says why the last one cannot be removed (plan needs a card: %s)', async (cardRequired, reason) => {
    answer({ paymentMethods: { ...owned, cardRequired, lastCardRemovable: false, lastCardReason: 'SERVER SENTENCE' } });
    const text = textOf(await page());
    expect(text).toContain(reason);
    expect(text).not.toContain('SERVER SENTENCE');
  });
});

describe('invoices', () => {
  const open1 = invoice('in_2', { amountPaid: 0, status: 'open', periodStart: null });

  it('explains the empty list', async () => {
    expect(textOf(await page())).toContain('InvoicesNo invoices yet. An invoice appears here each time your plan is charged, marked Paid or Unpaid, with a Pay now button on anything unpaid.');
  });

  it('lists what was charged, what is owed and in which state', async () => {
    answer({ invoices: [invoice('in_1'), open1, invoice('in_3', { status: 'in_review' })], paypalConfig: { enabled: true }, payfyioConfig: { enabled: true } });
    const rows = (await page()).all('tr').map(textOf);
    expect(rows[0]).toBe('DateInvoicePeriodAmountOutstandingStatusActions');
    expect(rows[1]).toMatch(/in_1Nov 15, 2026 - Dec 15, 2026\$25\.00Paid: \$25\.00\$0\.00PaidInvoiceReceiptDetails$/);
    expect(rows[2]).toMatch(/in_2N\/A\$25\.00Paid: \$0\.00\$25\.00OpenPay nowPay with PayPalPay with PayfyioInvoiceDetails$/);
    expect(rows[3]).toContain('$0.00in_review');
  });

  it('pays exactly the invoice whose button was pressed', async () => {
    answer({ invoices: [open1], retryPayment: { success: false, message: '' } });
    await press(await page(), 'Pay now');
    expect(world.billing.retryPayment).toHaveBeenCalledWith('team', undefined, 'in_2');
    expect(world.toasts).toEqual(['error: Payment failed. Please check your card.']);
  });

  it('opens the details', async () => {
    answer({ invoices: [open1] });
    const root = await page();
    await press(root, 'Details');
    const text = textOf(dialog(root));
    expect(text).toContain('Amount Due$25.00Amount Paid$0.00Outstanding Balance$25.00Download invoice');
    expect(text).toContain('Invoice is the bill for your records (accounting); the Receipt is proof of the payment (shows the card used).');
  });
});

describe('changing the plan', () => {
  it('offers every other plan and schedules a cheaper one', async () => {
    const midway = plan('team', 'Team', 1050);
    answer({
      plans: [free, midway, pro, scale],
      previewCheaperPlan: { kind: 'scheduled', effectiveAt: '2027-01-15T12:00:00Z', nextCharge: 1050 },
      changePlan: { message: 'SERVER SENTENCE', scheduled: true, effectiveAt: '2027-01-15T12:00:00Z' },
    });
    const root = await page();
    await press(root, 'Cancel Subscription');
    expect(textOf(dialog(root))).toBe(
      'Change or cancel your plan | You are on Pro. Pick the plan you want instead.' +
        'Upgrade to ScaleStarts now; the unused part of your plan is credited.$1000/mo' +
        'Switch to TeamStarts when your paid period ends.$10.50/mo' +
        'Downgrade to FreeEnds the paid plan when the period ends. Usage must fit the Free limits.$0/mo',
    );
    await press(dialog(root), 'Switch to TeamStarts when your paid period ends.$10.50/mo');
    expect(textOf(dialog(root))).toBe(
      'Move to Team | Nothing is charged or refunded today.You keep Pro until Jan 15, 2027, the end of the period you paid for. Then your plan moves to Team and $10.50/mo is charged.You can undo this from the billing page until then.BackMove to Team',
    );
    await press(dialog(root), 'Move to Team');
    expect(world.billing.changePlan).toHaveBeenCalledWith('team', 'team');
    expect(world.toasts).toEqual(['success: You move to the Team plan on Jan 15, 2027. Until then you keep your current plan.']);
  });

  it('shows the credit and the amount of an upgrade before it is bought', async () => {
    answer({
      previewPlanChange: {
        currentPlan: pro, targetPlan: scale, currency: 'usd', dueNow: 98_765, subtotal: 0, total: 0, prorationCredit: 1235, nextPaymentAt: '2027-01-15T12:00:00Z',
        lines: [{ description: 'basefyio Scale (full month)', amount: 100_000 }, { description: 'Credit from Pro (unused time)', amount: 1235, proration: true }],
      },
      changePlan: {},
    });
    const root = await page();
    await press(root, 'Upgrade');
    expect(textOf(dialog(root))).toBe(
      'Confirm Upgrade | Review prorated billing details before moving to a higher plan.Current planPro ($20.00/mo)New planScale ($1,000.00/mo)' +
        'Billing Breakdownbasefyio Scale (full month)$1,000.00Credit from Pro (unused time)-$12.35' +
        'Amount Due Today$987.65$12.35 credit applied from your current plan.Next billing date: Jan 15, 2027' +
        'Your plan will be upgraded immediately and $987.65 will be charged to your payment method now.CancelConfirm Upgrade',
    );
    await press(dialog(root), 'Confirm Upgrade');
    expect(world.billing.changePlan).toHaveBeenCalledWith('team', 'scale');
    expect(world.toasts).toEqual(['success: Plan changed to Scale']);
  });

  it.each([['Downgrade to Free', 'Move to Free'], ['Upgrade', 'Confirm Upgrade']])('%s: a refusal over the limits names them, also from an API that only writes them', async (button, confirm) => {
    const limits = [{ resource: 'projects', label: 'Projects', unit: 'count', current: '1234', limit: '5', hint: 'H' }];
    const code = button === 'Upgrade' ? 'over_plan_limits' : 'over_free_limits';
    const refusals = [{ plan: 'Scale', limits }, { plan: 'Scale' }].map((details) => Object.assign(new Error('SERVER SENTENCE'), { status: 400, code, details }));
    const refuse = async () => { throw refusals.shift(); };
    answer({
      previewDowngrade: { currency: 'usd', canProceed: true, outstanding: { total: 0, droppedUpgrade: 0 }, steps: [], limits: { blockers: [], warnings: [] } },
      previewPlanChange: { currentPlan: pro, targetPlan: scale, currency: 'usd', dueNow: 0, subtotal: 0, total: 0, prorationCredit: 0, nextPaymentAt: null, lines: [] },
      downgrade: refuse, changePlan: refuse,
    });
    const file = await import('../../messages/en/serverErrors.json');
    await serverErrorLoader('en', async () => file as never)();
    const root = await page();
    await press(root, button);
    await press(dialog(root), confirm);
    await press(dialog(root), confirm);
    const plan = button === 'Upgrade' ? 'Scale' : 'Free plan';
    expect(world.toasts).toEqual([`error: Reduce your usage to the ${plan} limits first. Projects: 1,234 of 5.`, 'error: SERVER SENTENCE']);
  });

  it.each([
    [{ scheduled: true, effectiveAt: '2027-01-15T12:00:00Z' }, 'You move to the Free plan on Jan 15, 2027. Until then you keep your current plan.'],
    [{ scheduled: false, effectiveAt: null }, 'You are now on the Free plan.'],
  ])('says in its own words when Free starts: %j', async (move, sentence) => {
    answer({
      previewDowngrade: { currency: 'usd', canProceed: true, outstanding: { total: 0, droppedUpgrade: 0 }, steps: [], limits: { blockers: [], warnings: [] } },
      downgrade: { message: 'SERVER SENTENCE', ...move },
    });
    const root = await page();
    await press(root, 'Downgrade to Free');
    await press(dialog(root), 'Move to Free');
    expect(world.toasts).toEqual([`success: ${sentence}`]);
  });

  it('lists what stands in the way of Free', async () => {
    answer({
      previewDowngrade: {
        currency: 'usd', alreadyScheduled: true, canProceed: true, outstanding: { total: 2000, droppedUpgrade: 1 },
        steps: [{ key: 'pay', title: 'Pay', status: 'blocked', detail: 'Owed.' }, { key: 'limits', title: 'Fit', status: 'blocked', detail: 'Too big.' }],
        limits: {
          blockers: [{ resource: 'db', label: 'Database size', unit: 'bytes', current: String(5 * 1024 ** 3), limit: String(1024 ** 3), hint: 'Delete data.' }],
          warnings: [{ resource: 'api', label: 'API requests', unit: 'count', current: '60000', limit: '50000', hint: 'Resets monthly.' }],
        },
      },
    });
    const root = await page();
    await press(root, 'Downgrade to Free');
    expect(textOf(dialog(root))).toBe(
      'Move to the Free plan | Three steps, in this order. Nothing is deleted for you.1. Pay outstanding invoicesOwed.2. Fit within the Free plan limitsToo big.Database size: 5.0 GB of 1.0 GB. Delete data.' +
        'This month is already above the Free limits (this does not block the move):API requests: 60,000 of 50,000. Resets monthly.' +
        'The upgrade whose payment failed is cancelled and not charged.Your move to Free is already scheduled.Add a cardKeep my planPay $20.00 and move to Free',
    );
  });
});

describe('Payfyio', () => {
  it.each([
    ['upgrade', 'Your plan upgrade payment of $25.00 is due. You can also pay it with Payfyio.'],
    ['renewal', 'Your renewal payment of $25.00 is due. You can also pay it with Payfyio.'],
  ])('names the %s that is owed', async (kind, sentence) => {
    answer({ payfyioConfig: { enabled: true }, payfyioDebt: { payable: true, kind, amountCents: 2500, currency: 'usd' } });
    expect(textOf(await page())).toContain(sentence);
  });

  it('never says paid after a return', async () => {
    world.query = 'payfyio=return&payfyio_status=succeeded';
    await page();
    expect(world.toasts).toEqual(['info: Verifying your Payfyio payment. This can take a minute.']);
  });
});
