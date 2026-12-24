'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { CreditCard, Check, AlertTriangle, Building2, Circle, Gauge, Gem, GraduationCap, Receipt, Rocket, XCircle } from 'lucide-react';
import { IconTile } from '@/components/ui/icon-tile';
import { PageHeader } from '@/components/ui/page-header';
// `/pure` does not inject the third-party script on import; it loads only when
// loadStripe() is called, which happens the first time the card form opens (#151).
import { loadStripe } from '@stripe/stripe-js/pure';
import { Elements, CardNumberElement, CardExpiryElement, CardCvcElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { toast } from 'sonner';
import { billingAccountForm, billingForbidden, billingIncomplete } from '@/lib/billing-page';
import { latestRequest } from '@/lib/latest-request';
import { api, type DowngradePreview, type PlanLimitFinding, type SavedCards } from '@/lib/api';
import { FunctionsUsageCard } from '@/components/functions/functions-usage-card';
import { useDashboard, orgPath } from '@/lib/dashboard-context';
import { CARDS_CHANGED_EVENT } from '@/lib/card-gate';
import { OrganizationChooser } from '@/components/organization-chooser';
import { billingEntry, formatMoney, invoiceStatusKey, isBillingActionQuery, PLAN_CURRENCY } from '@/lib/billing-summary';
import { PageSkeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ProjectCostsPanel } from '@/components/project-costs-panel';
import { PlanChangeDialog } from '@/components/billing-plan-change-dialog';
import type { TeamCostReport } from '@/lib/types';
import { formatDate, formatDateTime, uiLocale } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { stripeElementLocale } from '@/lib/i18n/stripe-locale';
import { openPayfyioCheckout, payfyioStatusMessage, readPayfyioReturn } from '@/lib/payfyio-checkout';
import { downgradeStepText, lastCardText, overLimitValues, planLimitAmounts, planLimitText, planMoveText, studentResultText } from '@/lib/i18n/billing-text';
import { PLAN_NAME } from '@/lib/plan-display';
import { ENTERPRISE_CONTACT_HREF } from '@/lib/plan-resources';
import { formatFixed, formatUsageSize } from '@/lib/billing-format';
import { FormSelect } from '@/components/ui/form-select';
import { confirmDialog } from '@/components/ui/confirm-dialog';

let stripeLoading: ReturnType<typeof loadStripe> | null = null;
function getStripePromise() {
  const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  if (!key) return null;
  if (!stripeLoading) stripeLoading = loadStripe(key);
  return stripeLoading;
}

interface Plan {
  id: string;
  name: string;
  displayName: string;
  maxProjects: number | null;
  maxStorageBytes: string | null;
  maxTeamMembers: number | null;
  maxDbSizeBytes: string | null;
  maxApiRequests: number | null;
  maxBandwidthBytes: string | null;
  maxMau: number | null;
  dedicatedDb: boolean;
  dedicatedStorage: boolean;
  priceMonthly: number;
  features: Record<string, boolean> | null;
}

interface Subscription {
  id: string;
  status: string;
  plan: Plan;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasPaymentMethod?: boolean;
  accountStatus?: 'ACTIVE' | 'FROZEN' | 'CANCELLED';
  nextBillingDate?: string | null;
  retryCount?: number;
  /** False when the server would answer billing changes with 403 (not the owner). */
  canManage?: boolean;
  /** A move to a cheaper paid plan waiting for the end of the paid period. */
  scheduledPlanChange?: { planName: string; at: string } | null;
}

interface Usage {
  projectCount: number;
  storageBytes: string;
  memberCount: number;
  dbSizeBytes: string;
  apiRequestsMonth: number;
  bandwidthMonth: string;
  mauCount: number;
  /** When the stored sizes were last measured (the newest of the hourly and 6-hourly passes). */
  lastCalculatedAt?: string;
}

interface LimitMetric {
  metric: 'api_requests' | 'egress' | 'mau' | 'db_size';
  label: string;
  unit: 'count' | 'bytes';
  current: string;
  limit: string | null;
  percent: number | null;
  level: 'ok' | 'warning' | 'limit' | 'over_grace';
  mode: 'off' | 'warn' | 'enforce';
  blocking: boolean;
  wouldBlock: boolean;
}

interface LimitsStatus {
  exempt: boolean;
  metrics: LimitMetric[];
  upgradeUrl: string;
}

interface Invoice {
  id: string;
  stripeInvoiceId?: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  status: string;
  invoiceUrl: string | null;
  invoicePdf: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
}

interface UpgradePreview {
  currentPlan: { name: string; displayName: string; priceMonthly: number };
  targetPlan: { name: string; displayName: string; priceMonthly: number };
  currency: string;
  dueNow: number;
  subtotal: number;
  total: number;
  prorationCredit?: number;
  prorationTotal?: number;
  nextPaymentAt?: string | null;
  currentPeriodEnd?: string | null;
  lines: Array<{
    description: string;
    amount: number;
    currency?: string;
    proration?: boolean;
  }>;
}

function invoiceStatusBadge(status: string) {
  const normalized = (status || '').toLowerCase();
  if (normalized === 'paid') return 'bg-success-subtle text-success-text';
  if (normalized === 'payment_failed' || normalized === 'uncollectible' || normalized === 'unpaid')
    return 'bg-danger-subtle text-danger-text';
  if (normalized === 'open' || normalized === 'draft') return 'bg-warning-subtle text-warning-text';
  return 'bg-muted text-muted-foreground';
}

// ── Card Form (inside Stripe Elements) ──────────────────

function CardForm({
  teamId,
  onSuccess,
  onCancel,
  autoRetryOnSuccess,
  offerMakeDefault,
}: {
  teamId: string;
  onSuccess: () => void;
  onCancel: () => void;
  autoRetryOnSuccess?: boolean;
  /** The team already has a card: let the customer choose whether this one becomes the default. */
  offerMakeDefault?: boolean;
}) {
  const t = useTranslations('billing.cardForm');
  const tErrors = useTranslations('errors');
  const [makeDefault, setMakeDefault] = useState(true);
  const stripe = useStripe();
  const elements = useElements();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stripe renders CardElement in an iframe where the app's CSS variables
  // (hsl(var(--foreground))) don't resolve, so the text fell back to black and
  // was unreadable on the dark card form. Resolve the theme colors to concrete
  // values at runtime so the input text matches the surrounding theme.
  const [cardStyle, setCardStyle] = useState({
    base: {
      fontSize: '16px',
      color: '#ffffff',
      '::placeholder': { color: '#94a3b8' },
    },
    invalid: { color: '#ef4444' },
  });
  useEffect(() => {
    // Resolve theme colors to a concrete rgb() that Stripe's iframe accepts.
    // Passing hsl(var(--x)) or the modern space-separated hsl(0 0% 98%) breaks
    // Stripe's stricter CSS parser, which can leave the card field unstyled or
    // blank — so let the browser compute the final color for us.
    const probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
    const resolve = (cssColor: string, fallback: string) => {
      try {
        probe.style.color = '';
        probe.style.color = cssColor;
        const c = getComputedStyle(probe).color;
        return c && c.startsWith('rgb') ? c : fallback;
      } catch {
        return fallback;
      }
    };
    const next = {
      base: {
        fontSize: '16px',
        color: resolve('hsl(var(--foreground))', '#ffffff'),
        '::placeholder': { color: resolve('hsl(var(--muted-foreground))', '#94a3b8') },
      },
      invalid: { color: resolve('hsl(var(--destructive))', '#ef4444') },
    };
    document.body.removeChild(probe);
    setCardStyle(next);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements) return;

    setSaving(true);
    setError(null);

    try {
      // Split fields (number, expiry, CVC): confirming with the number element
      // picks up the other two from the same Elements group.
      const cardElement = elements.getElement(CardNumberElement);
      if (!cardElement) throw new Error(t('fieldMissing'));

      // Confirm against a freshly created SetupIntent. If Stripe reports the
      // intent as missing or already spent — a stale, expired or one-off bad
      // client secret, the shape behind the "No such setupintent" a customer
      // once saw — the intent is single-use, so a second attempt reuses nothing:
      // fetch a brand-new one and confirm that. One retry is enough; a real
      // problem (a declined card, a configuration fault) fails the same way
      // twice and is surfaced plainly rather than as Stripe's raw id string.
      const confirmOnce = async () => {
        const { clientSecret } = await api.billing.createSetupIntent(teamId);
        return stripe.confirmCardSetup(clientSecret, {
          payment_method: { card: cardElement },
        });
      };

      const isStaleIntent = (e?: { code?: string; message?: string }) =>
        e?.code === 'resource_missing' ||
        e?.code === 'setup_intent_unexpected_state' ||
        /no such setupintent/i.test(e?.message || '');

      let { setupIntent, error: stripeError } = await confirmOnce();
      if (stripeError && isStaleIntent(stripeError)) {
        ({ setupIntent, error: stripeError } = await confirmOnce());
      }

      if (stripeError) {
        // Never show Stripe's raw "No such setupintent: seti_…" to a customer.
        setError(
          isStaleIntent(stripeError)
            ? t('startFailed')
            : stripeError.message || t('verificationFailed'),
        );
        return;
      }

      if (setupIntent?.payment_method) {
        await api.billing.attachPaymentMethod(
          teamId,
          setupIntent.payment_method as string,
          !offerMakeDefault || makeDefault || !!autoRetryOnSuccess,
        );
        
        // If account is frozen, automatically retry payment with new card
        if (autoRetryOnSuccess) {
          toast.info(t('retrying'));
          try {
            const result = await api.billing.retryPayment(teamId, setupIntent.payment_method as string);
            if (result.success) {
              toast.success(t('retrySucceeded'));
            } else {
              toast.error(t('retryDeclined'));
            }
          } catch (retryErr: any) {
            toast.error(errorText(retryErr, tErrors, { fallback: t('retryFailed') }));
          }
        } else {
          toast.success(t('added'));
        }
        
        onSuccess();
      }
    } catch (err: any) {
      setError(errorText(err, tErrors, { fallback: t('saveFailed') }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-sm font-medium">{t('number')}</label>
          <div className="rounded-lg border bg-background px-3 py-3">
            <CardNumberElement options={{ style: cardStyle, showIcon: true, placeholder: '1234 1234 1234 1234' }} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">{t('expiry')}</label>
            <div className="rounded-lg border bg-background px-3 py-3">
              <CardExpiryElement options={{ style: cardStyle }} />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">{t('securityCode')}</label>
            <div className="rounded-lg border bg-background px-3 py-3">
              <CardCvcElement options={{ style: cardStyle, placeholder: t('securityCodePlaceholder') }} />
            </div>
          </div>
        </div>
      </div>
      {offerMakeDefault && !autoRetryOnSuccess && (
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
          {t('makeDefault')}
        </label>
      )}
      {error && (
        <div className="flex items-center gap-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" />
          {error}
        </div>
      )}
      <div className="flex justify-end gap-3">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          {t('cancel')}
        </Button>
        <Button type="submit" disabled={saving || !stripe}>
          {saving ? t('saving') : t('save')}
        </Button>
      </div>
    </form>
  );
}

// ── Main Page ───────────────────────────────────────────

// ISO 3166-1 alpha-2 codes. Intl also names retired codes (DD, FX, SU, YU, ...) that repeat a
// current country under the same name, so the list is fixed instead of probing Intl.
const ISO_COUNTRY_CODES = 'AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS SS ES LK SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW'.split(' ');

// Names come from the browser's own data, in the language of the interface; each ISO code appears once.
function countryOptions(current: string): [string, string][] {
  const names = new Intl.DisplayNames([uiLocale()], { type: 'region' });
  const list: [string, string][] = [];
  for (const code of ISO_COUNTRY_CODES) {
    let name: string | undefined;
    try { name = names.of(code); } catch { /* unknown to this browser */ }
    if (name && name !== code) list.push([code, name]);
  }
  list.sort((x, y) => x[1].localeCompare(y[1], uiLocale()));
  // An older free-text value stays visible until the owner picks a country.
  if (current && !list.some(([c]) => c === current)) list.unshift([current, current]);
  return list;
}

/**
 * /dashboard/billing follows the top bar: All organizations asks which organization first. An
 * organization address shows that organization (its layout asks the same question).
 */
export default function BillingPage() {
  const t = useTranslations('billing');
  const { activeTeamId, viewTeamId, setViewTeamId, teams, features, featuresLoaded, refreshTeams } = useDashboard();
  const searchParams = useSearchParams();
  const pathname = usePathname() ?? '';
  const onOwnAddress = pathname === '/dashboard/billing';
  const action = isBillingActionQuery(searchParams);

  // Without the organization pages the card and payment links stay on this address, and lose
  // their query once handled: move the top bar to the organization they belong to.
  const activeTeam = teams.find((team) => team.id === activeTeamId);
  const hasOwnPage = features.organizations_ui && !!activeTeam?.publicId;
  useEffect(() => {
    if (onOwnAddress && action && viewTeamId === 'all' && featuresLoaded && !hasOwnPage) setViewTeamId(activeTeamId);
  }, [onOwnAddress, action, viewTeamId, featuresLoaded, hasOwnPage, activeTeamId, setViewTeamId]);

  const entry = onOwnAddress
    ? billingEntry({ viewTeamId, activeTeamId, organizationCount: teams.length, action })
    : 'organization';
  // All organizations: ask which one first (owner, 2026-12-15); the choice moves the top bar too.
  if (entry === 'summary') return <OrganizationChooser section="billing" />;
  if (entry === 'wait') {
    return (
      <div className="space-y-4">
        <PageSkeleton rows={4} />
        <div className="text-center">
          <Button
            variant="outline"
            size="sm"
            onClick={() => (viewTeamId === 'all' ? refreshTeams() : setViewTeamId(activeTeamId))}
          >
            {t('reload')}
          </Button>
        </div>
      </div>
    );
  }
  return <OrganizationBillingPage />;
}

function OrganizationBillingPage() {
  const locale = useLocale();
  const t = useTranslations('billing');
  const tDowngrade = useTranslations('billing.downgrade');
  const tChange = useTranslations('billing.change');
  const tStudent = useTranslations('billing.student');
  const tCards = useTranslations('billing.cards');
  const tErrors = useTranslations('errors');
  // For effects and for answers that come long after a click: `t` in their dependencies would run them again.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };
  const { activeTeamId, refreshKey, teams, features, featuresLoaded } = useDashboard();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? '';

  // With the organization pages on, /dashboard/billing is the old address of
  // the active organization's billing page (Stripe still returns here):
  // forward there with the query string, so the success banner survives.
  useEffect(() => {
    if (!featuresLoaded || !features.organizations_ui || pathname !== '/dashboard/billing') return;
    const team = teams.find((item) => item.id === activeTeamId);
    if (!team?.publicId) return;
    router.replace(orgPath(team, '/billing') + window.location.search);
  }, [featuresLoaded, features.organizations_ui, pathname, teams, activeTeamId, router]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [limits, setLimits] = useState<LimitsStatus | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [projectCosts, setProjectCosts] = useState<TeamCostReport | null>(null);
  const [loading, setLoading] = useState(true);
  // The platform's own availability this month, read-only; the status page has the detail.
  const [availability, setAvailability] = useState<{ monthAvailabilityPct: number | null; statusUrl: string } | null>(null);
  useEffect(() => {
    api.platformStatus
      .availability()
      .then(setAvailability)
      .catch(() => {});
  }, []);
  const [changingPlan, setChangingPlan] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<{
    brand: string | null;
    last4: string | null;
    expMonth: number | null;
    expYear: number | null;
  } | null>(null);
  const [cards, setCards] = useState<SavedCards | null>(null);
  const [cardBusy, setCardBusy] = useState<string | null>(null);
  const [showDowngradeDialog, setShowDowngradeDialog] = useState(false);
  const [showPlanChange, setShowPlanChange] = useState(false);
  const [downgradePreview, setDowngradePreview] = useState<DowngradePreview | null>(null);
  const [loadingDowngrade, setLoadingDowngrade] = useState(false);
  const [downgrading, setDowngrading] = useState(false);
  const [billingAccount, setBillingAccount] = useState<any>(null);
  const [editingAccount, setEditingAccount] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [showCardDialog, setShowCardDialog] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [payingInvoice, setPayingInvoice] = useState(false);
  const [paypalEnabled, setPaypalEnabled] = useState(false);
  const paypalHandled = useRef(false);
  // Payfyio: an additional way to pay; the webhook settles, the page only verifies.
  const [payfyioEnabled, setPayfyioEnabled] = useState(false);
  const [payfyioDebt, setPayfyioDebt] = useState<{ payable: boolean; kind?: 'renewal' | 'upgrade'; amountCents?: number; currency?: string } | null>(null);
  const [payfyioBusy, setPayfyioBusy] = useState(false);
  const [payfyioVerifying, setPayfyioVerifying] = useState(false);
  const payfyioClose = useRef<(() => void) | null>(null);
  const payfyioPoll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const payfyioHandled = useRef(false);
  const [resuming, setResuming] = useState(false);
  const [pendingUpgradePlan, setPendingUpgradePlan] = useState<Plan | null>(null);
  const [showUpgradeDialog, setShowUpgradeDialog] = useState(false);
  const [upgradeTargetPlan, setUpgradeTargetPlan] = useState<Plan | null>(null);
  const [upgradePreview, setUpgradePreview] = useState<UpgradePreview | null>(null);
  const [loadingUpgradePreview, setLoadingUpgradePreview] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [studentEmail, setStudentEmail] = useState('');
  const [studentCode, setStudentCode] = useState('');
  const [studentStep, setStudentStep] = useState<'email' | 'code'>('email');
  const [verifyingStudent, setVerifyingStudent] = useState(false);
  const [studentResult, setStudentResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [accountForm, setAccountForm] = useState(() => billingAccountForm(null));
  const [loadFailed, setLoadFailed] = useState(false);
  const [noAccess, setNoAccess] = useState(false);

  // An answer for the organization shown before must never appear under this one, and a slow
  // price preview must never stand beside the button that buys another plan.
  const shownTeam = useRef(activeTeamId);
  shownTeam.current = activeTeamId;
  const [loads] = useState(latestRequest);
  const [previews] = useState(latestRequest);

  const loadData = useCallback(async () => {
    if (!activeTeamId || shownTeam.current !== activeTeamId) return;
    const isNewest = loads.next();
    setLoading(true);
    try {
      const results = await Promise.allSettled([
        api.billing.plans(),
        api.billing.subscription(activeTeamId),
        api.billing.usage(activeTeamId),
        api.billing.invoices(activeTeamId),
        api.billing.account(activeTeamId),
        api.billing.paymentMethod(activeTeamId),
        api.billing.projectCosts(activeTeamId),
        api.billing.paymentMethods(activeTeamId),
        api.billing.limits(activeTeamId),
      ]);

      if (!isNewest()) return;
      setNoAccess(billingForbidden(results[1]));
      setLoadFailed(billingIncomplete(results, [0, 1, 5]));

      const val = <T,>(r: PromiseSettledResult<T>, fallback: T): T =>
        r.status === 'fulfilled' ? r.value : fallback;

      setPlans(val(results[0], []) || []);
      setSubscription(val(results[1], null));
      setUsage(val(results[2], null));
      setInvoices(val(results[3], []) || []);
      setBillingAccount(val(results[4], null));
      setPaymentMethod(val(results[5], null));
      setProjectCosts(val(results[6], null));
      setCards(val(results[7], null));
      // The dashboard's card gate asks again: a card may just have been added.
      window.dispatchEvent(new Event(CARDS_CHANGED_EVENT));
      setLimits(val(results[8] as PromiseSettledResult<LimitsStatus | null>, null));
    } catch (err) {
      console.error('Failed to load billing data:', err);
    } finally {
      if (isNewest()) setLoading(false);
    }
  }, [activeTeamId, refreshKey, loads]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    api.billing.paypalConfig().then((c) => setPaypalEnabled(c.enabled)).catch(() => {});
  }, []);

  useEffect(() => {
    api.billing.payfyioConfig().then((c) => setPayfyioEnabled(c.enabled)).catch(() => {});
    // Unmount: close an open checkout and stop verifying.
    return () => {
      payfyioClose.current?.();
      if (payfyioPoll.current) clearTimeout(payfyioPoll.current);
    };
  }, []);

  // A failed renewal or upgrade has no invoice row; the server says whether Payfyio can pay it.
  useEffect(() => {
    if (!payfyioEnabled || !activeTeamId) return;
    let cancelled = false;
    api.billing
      .payfyioDebt(activeTeamId)
      .then((debt) => !cancelled && setPayfyioDebt(debt))
      .catch(() => !cancelled && setPayfyioDebt(null));
    return () => { cancelled = true; };
  }, [payfyioEnabled, activeTeamId, refreshKey]);

  // Poll until the webhook has settled the payment; the browser events never mark anything paid.
  const verifyPayfyio = useCallback(
    (target: { invoiceId: string } | 'debt') => {
      if (!activeTeamId) return;
      if (payfyioPoll.current) clearTimeout(payfyioPoll.current);
      setPayfyioVerifying(true);
      let tries = 0;
      const tick = async () => {
        if (shownTeam.current !== activeTeamId) return;
        tries++;
        let done = false;
        try {
          if (target === 'debt') {
            const d = await api.billing.payfyioDebt(activeTeamId);
            if (shownTeam.current === activeTeamId) setPayfyioDebt(d);
            done = !d.payable;
          } else {
            const list = await api.billing.invoices(activeTeamId);
            done = (list || []).some((i: any) => i.id === target.invoiceId && (i.status || '').toLowerCase() === 'paid');
          }
        } catch {
          // A transient error is simply the next try.
        }
        if (shownTeam.current !== activeTeamId) return;
        if (done) {
          setPayfyioVerifying(false);
          toast.success(text.current.t('payfyio.received'));
          loadData();
          return;
        }
        if (tries >= 15) {
          setPayfyioVerifying(false);
          toast.info(text.current.t('payfyio.stillVerifying'));
          loadData();
          return;
        }
        payfyioPoll.current = setTimeout(tick, 4000);
      };
      payfyioPoll.current = setTimeout(tick, 2000);
    },
    [activeTeamId, loadData],
  );

  async function payWithPayfyio(target: { invoiceId: string } | 'debt') {
    if (!activeTeamId) return;
    setPayfyioBusy(true);
    try {
      const { sessionToken, publicId } =
        target === 'debt'
          ? await api.billing.createPayfyioDebtSession(activeTeamId)
          : await api.billing.createPayfyioInvoiceSession(activeTeamId, target.invoiceId);
      payfyioClose.current?.();
      let attempted = false;
      payfyioClose.current = openPayfyioCheckout(publicId, sessionToken, {
        onAttempt: (name, detail) => {
          if (name === 'payfyio:error') {
            toast.error(text.current.t(`payfyio.${payfyioStatusMessage(detail?.status || 'failed').key}`));
            return;
          }
          if (payfyioStatusMessage(detail?.status).tone === 'error') return;
          attempted = true;
        },
        // Busy only until the script is up: a checkout that never reports back must not
        // leave the buttons disabled; clicking again replaces it. No timeout on an open checkout.
        onLoad: () => setPayfyioBusy(false),
        onLoadError: () => {
          payfyioClose.current = null;
          setPayfyioBusy(false);
          toast.error(text.current.t('payfyio.loadFailed'));
        },
        onClose: () => {
          payfyioClose.current = null;
          setPayfyioBusy(false);
          if (attempted) verifyPayfyio(target);
        },
      });
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('payfyio.startFailed') }));
      setPayfyioBusy(false);
    }
  }

  // Back from a Payfyio redirect: show the status (display only), reload, clean the URL.
  useEffect(() => {
    if (!activeTeamId || !featuresLoaded || payfyioHandled.current) return;
    const back = readPayfyioReturn(searchParams);
    if (!back) return;
    const team = teams.find((item) => item.id === activeTeamId);
    // As for PayPal: the old address forwards to the organization page with this query string.
    if (features.organizations_ui && team?.publicId && pathname === '/dashboard/billing') return;
    payfyioHandled.current = true;
    const msg = payfyioStatusMessage(back.status);
    if (msg.tone === 'error') toast.error(text.current.t(`payfyio.${msg.key}`));
    else toast.info(text.current.t(`payfyio.${msg.key}`));
    loadData();
    router.replace(pathname);
  }, [searchParams, activeTeamId, featuresLoaded, features.organizations_ui, teams, pathname, router, loadData]);

  // PayPal sends the customer back with ?paypal=return&token=<order id>: capture, report, clean the URL.
  useEffect(() => {
    const flow = searchParams.get('paypal');
    if (!flow || !activeTeamId || !featuresLoaded || paypalHandled.current) return;
    const team = teams.find((item) => item.id === activeTeamId);
    // The old address forwards to the organization page with this query string; handle it there.
    if (features.organizations_ui && team?.publicId && pathname === '/dashboard/billing') return;
    paypalHandled.current = true;
    const orderId = searchParams.get('token');
    const clean = () => router.replace(pathname);
    if (flow !== 'return' || !orderId) {
      toast.info(text.current.t('pay.payPalCanceled'));
      clean();
      return;
    }
    api.billing
      .capturePayPal(activeTeamId, orderId)
      .then((r) => (r.success ? toast.success(text.current.t('pay.succeeded')) : toast.error(text.current.t('pay.payPalFailed'))))
      .catch((err: any) => toast.error(errorText(err, text.current.tErrors, { fallback: text.current.t('pay.payPalFailed') })))
      .finally(() => {
        loadData();
        clean();
      });
  }, [searchParams, activeTeamId, featuresLoaded, features.organizations_ui, teams, pathname, router, loadData]);

  useEffect(() => { setAccountForm(billingAccountForm(billingAccount)); }, [billingAccount]);

  const success = searchParams.get('success');
  const canceled = searchParams.get('canceled');

  // Banners and signup link here with ?addCard=1: open the card form directly.
  const addCard = searchParams.get('addCard');
  useEffect(() => {
    if (addCard) setShowCardDialog(true);
  }, [addCard]);

  // Nothing typed for one team may carry over to the next.
  useEffect(() => {
    setStudentEmail('');
    setStudentCode('');
    setStudentStep('email');
    setStudentResult(null);
    setEditingAccount(false);
    setBillingAccount(null);
    setAccountForm(billingAccountForm(null));
    setPendingUpgradePlan(null);
    setShowUpgradeDialog(false);
    setUpgradeTargetPlan(null);
    setShowDowngradeDialog(false);
    setPayfyioDebt(null);
    setPayfyioVerifying(false);
  }, [activeTeamId]);

  const studentText = (res: { message: string; messageCode?: string; discountPercent?: number }) =>
    studentResultText(res, studentEmail.trim(), tStudent);

  const handleRequestStudentOtp = async () => {
    if (!activeTeamId || !studentEmail.trim()) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail.trim())) {
      setStudentResult({ ok: false, message: t('student.invalidEmail') });
      return;
    }
    setVerifyingStudent(true);
    setStudentResult(null);
    try {
      const res = await api.billing.requestStudentOtp(activeTeamId, studentEmail.trim());
      if (res.otpSent) {
        setStudentStep('code');
        setStudentResult({ ok: true, message: studentText(res) });
      } else {
        setStudentResult({ ok: false, message: studentText(res) });
      }
    } catch (err: any) {
      setStudentResult({ ok: false, message: errorText(err, tErrors, { fallback: t('student.sendFailed') }) });
    } finally {
      setVerifyingStudent(false);
    }
  };

  const handleConfirmStudentOtp = async () => {
    if (!activeTeamId || !studentCode.trim()) return;
    setVerifyingStudent(true);
    setStudentResult(null);
    try {
      const res = await api.billing.confirmStudentOtp(activeTeamId, studentEmail.trim(), studentCode.trim());
      setStudentResult({ ok: res.verified, message: studentText(res) });
      if (res.verified) {
        toast.success(studentText(res));
        setStudentStep('email');
        setStudentCode('');
        loadData();
      }
    } catch (err: any) {
      setStudentResult({ ok: false, message: errorText(err, tErrors, { fallback: t('student.verifyFailed') }) });
    } finally {
      setVerifyingStudent(false);
    }
  };

  async function payInvoiceWithPayPal(invoiceId: string) {
    if (!activeTeamId) return;
    setPayingInvoice(true);
    try {
      const { approvalUrl } = await api.billing.createPayPalOrder(activeTeamId, invoiceId);
      window.location.href = approvalUrl;
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('pay.payPalStartFailed') }));
      setPayingInvoice(false);
    }
  }

  // The oldest invoice still owed; the banner buttons pay it, or the failed renewal when there is none.
  const oldestUnpaidInvoiceId = invoices
    .filter((inv) => inv.amountDue - inv.amountPaid > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()))
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0]?.id;

  // Pay an unpaid invoice with the card on file (exactly that invoice); with no card, ask for one first.
  async function payInvoiceNow(invoiceId?: string) {
    if (!activeTeamId) return;
    if (!paymentMethod) { setShowCardDialog(true); return; }
    setPayingInvoice(true);
    try {
      const result = await api.billing.retryPayment(activeTeamId, undefined, invoiceId);
      if (result.success) toast.success(t('pay.succeeded'));
      else toast.error(t('pay.declined'));
      await loadData();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('pay.failed') }));
    } finally {
      setPayingInvoice(false);
    }
  }

  async function downloadInvoicePdf(inv: Invoice, kind: 'invoice' | 'receipt' = 'invoice') {
    if (!activeTeamId) return;
    try {
      const blob = await api.billing.downloadInvoicePdf(activeTeamId, inv.id, kind);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${kind}-${inv.stripeInvoiceId || inv.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: kind === 'receipt' ? t('invoices.receiptFailed') : t('invoices.invoiceFailed') }));
    }
  }

  const handleChangePlan = async (planName: string) => {
    if (!activeTeamId) return;
    setChangingPlan(planName);
    try {
      await api.billing.changePlan(activeTeamId, planName);
      toast.success(t('plans.changed', { plan: plans.find((pl) => pl.name === planName)?.displayName ?? planName }));
      setShowUpgradeDialog(false);
      setUpgradeTargetPlan(null);
      setUpgradePreview(null);
      loadData();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('plans.changeFailed'), values: overLimitValues(err, tDowngrade) }));
    } finally {
      setChangingPlan(null);
    }
  };

  const handleOpenUpgradeDialog = async (plan: Plan, cardJustAdded = false) => {
    if (!activeTeamId) return;
    // An upgrade charges the card on file: without one, collect the card first and come back.
    if (!paymentMethod && !cardJustAdded) {
      setPendingUpgradePlan(plan);
      setShowCardDialog(true);
      toast.info(t('plans.cardFirst'));
      return;
    }
    setUpgradeTargetPlan(plan);
    setShowUpgradeDialog(true);
    const isNewest = previews.next();
    const stillShown = () => isNewest() && shownTeam.current === activeTeamId;
    setLoadingUpgradePreview(true);
    setUpgradePreview(null);
    try {
      const preview = await api.billing.previewPlanChange(activeTeamId, plan.name);
      if (stillShown()) setUpgradePreview(preview);
    } catch (err: any) {
      if (!stillShown()) return;
      setShowUpgradeDialog(false);
      setUpgradeTargetPlan(null);
      if (err.code === 'card_required') {
        setPendingUpgradePlan(plan);
        setShowCardDialog(true);
        toast.info(errorText(err, tErrors));
        return;
      }
      toast.error(errorText(err, tErrors, { fallback: t('upgrade.previewFailed') }));
    } finally {
      if (isNewest()) setLoadingUpgradePreview(false);
    }
  };

  // Moving to Free (also "Cancel Subscription"): show the three steps and their blockers first.
  const handleOpenDowngrade = async () => {
    if (!activeTeamId) return;
    setShowDowngradeDialog(true);
    setDowngradePreview(null);
    setLoadingDowngrade(true);
    try {
      setDowngradePreview(await api.billing.previewDowngrade(activeTeamId));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('downgrade.checkFailed', { plan: PLAN_NAME.free }) }));
      setShowDowngradeDialog(false);
    } finally {
      setLoadingDowngrade(false);
    }
  };

  const handleConfirmDowngrade = async () => {
    if (!activeTeamId) return;
    setDowngrading(true);
    setCanceling(true);
    try {
      const res = await api.billing.downgrade(activeTeamId);
      toast.success(planMoveText(res, PLAN_NAME.free, tChange));
      setShowDowngradeDialog(false);
      setDowngradePreview(null);
      loadData();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('downgrade.failed', { plan: PLAN_NAME.free }), values: overLimitValues(err, tDowngrade) }));
      // Show what changed (an invoice paid, a limit reached) before the next try.
      api.billing.previewDowngrade(activeTeamId).then(setDowngradePreview).catch(() => {});
    } finally {
      setDowngrading(false);
      setCanceling(false);
    }
  };

  const handleSetDefaultCard = async (id: string) => {
    if (!activeTeamId) return;
    setCardBusy(id);
    try {
      await api.billing.setDefaultPaymentMethod(activeTeamId, id);
      toast.success(t('cards.defaultChanged'));
      loadData();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('cards.defaultFailed') }));
    } finally {
      setCardBusy(null);
    }
  };

  const handleRemoveCard = async (id: string) => {
    if (!activeTeamId) return;
    if (!(await confirmDialog({ title: t('cards.confirmRemove.title'), description: t('cards.confirmRemove.description'), confirmText: t('cards.confirmRemove.confirm'), destructive: true }))) return;
    setCardBusy(id);
    try {
      await api.billing.removePaymentMethod(activeTeamId, id);
      toast.success(t('cards.removed'));
      loadData();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('cards.removeFailed') }));
    } finally {
      setCardBusy(null);
    }
  };

  const handleResume = async () => {
    if (!activeTeamId) return;
    setResuming(true);
    try {
      await api.billing.resumeSubscription(activeTeamId);
      toast.success(t('currentPlan.resumed'));
      loadData();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('currentPlan.resumeFailed') }));
    } finally {
      setResuming(false);
    }
  };

  const handleSaveBillingAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTeamId) return;
    setSavingAccount(true);
    try {
      const result = await api.billing.updateAccount(activeTeamId, accountForm);
      if (shownTeam.current === activeTeamId) {
        setBillingAccount(result);
        setEditingAccount(false);
      }
      toast.success(t('details.saved'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('details.saveFailed') }));
    } finally {
      setSavingAccount(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8">
        <div className="space-y-4">
          <div className="h-8 bg-muted rounded w-48" />
          <div className="h-64 bg-muted rounded" />
        </div>
      </div>
    );
  }

  if (noAccess) {
    return (
      <div className="space-y-6">
        <PageHeader title={t('title')} description={t('description')} />
        <div role="status" className="rounded-lg border border-warning-border bg-warning-subtle p-4 text-sm text-warning-text">
          {t('noAccess')}
        </div>
      </div>
    );
  }

  const currentPlan = subscription?.plan;
  const isLegacy = currentPlan?.name === 'legacy';
  // On Enterprise the plan cards give way to the way to higher limits; cancelling stays in the header.
  const isEnterprise =
    currentPlan?.name === 'enterprise' || (currentPlan as any)?.features?.enterprise === true;
  const isFree = currentPlan?.name === 'free';
  const isPaid = currentPlan && !isLegacy && !isFree;
  const scheduledPlan = subscription?.scheduledPlanChange
    ? plans.find((p) => p.name === subscription.scheduledPlanChange!.planName) ?? null
    : null;
  const canManage = subscription?.canManage !== false;
  const lastCardReason = lastCardText(!!cards?.cardRequired, currentPlan?.displayName, tCards);

  /** A status the page does not know is shown as the server sent it. */
  const statusLabel = (status: string) => {
    const key = invoiceStatusKey(status);
    return key ? t(`invoiceStatus.${key}`) : status;
  };
  const overLimit = (finding: PlanLimitFinding) => {
    const { label, hint } = planLimitText(finding, tDowngrade);
    return t('downgrade.overLimit', { resource: label, ...planLimitAmounts(finding), hint });
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div>
        <PageHeader title={t('title')} description={t('description')} />
        {!canManage && (
          <p className="mt-2 text-sm text-warning-text">
            {t('viewOnly')}
          </p>
        )}
        {availability && availability.monthAvailabilityPct !== null && (
          <p className="mt-2 text-xs text-muted-foreground">
            {t.rich('availability', {
              percent: formatFixed(availability.monthAvailabilityPct, 2),
              value: (words) => <span className="font-medium text-foreground">{words}</span>,
              link: (words) => (
                <a href={availability.statusUrl} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
                  {words}
                </a>
              ),
            })}
          </p>
        )}
      </div>

      {loadFailed && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning-border bg-warning-subtle p-4 text-sm text-warning-text">
          <span>{t('loadFailed.message')}</span>
          <Button variant="outline" size="sm" onClick={() => loadData()}>{t('loadFailed.retry')}</Button>
        </div>
      )}

      {/* Alerts */}
      {success && (
        <div className="p-4 bg-success-subtle border border-success-border rounded-lg text-success-text">
          {t('checkout.success')}
        </div>
      )}
      {canceled && (
        <div className="p-4 bg-warning-subtle border border-warning-border rounded-lg text-warning-text">
          {t('checkout.canceled')}
        </div>
      )}

      {/* Account Status Alerts */}
      {subscription?.accountStatus === 'FROZEN' && (
        <div className="p-6 bg-danger-subtle border border-danger-border rounded-md space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-danger-text shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="font-semibold text-danger-text">{t('suspended.title')}</h3>
              <p className="text-sm text-danger-text mt-1">
                {t('suspended.description')}
              </p>
              {subscription.retryCount && subscription.retryCount > 0 && (
                <p className="text-xs text-danger-text mt-2">
                  {t('suspended.attempts', { count: subscription.retryCount })}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {paymentMethod && (
              <Button
                onClick={() => payInvoiceNow(oldestUnpaidInvoiceId)}
                disabled={payingInvoice || !canManage}
                className="bg-danger text-white hover:bg-danger/90"
              >
                {payingInvoice ? t('suspended.retrying') : t('suspended.retry')}
              </Button>
            )}
            <Button
              variant={paymentMethod ? 'outline' : 'default'}
              onClick={() => setShowCardDialog(true)}
              className={paymentMethod ? undefined : 'bg-danger hover:bg-danger/90'}
            >
              {t('suspended.updateCard')}
            </Button>
          </div>
        </div>
      )}

      {payfyioVerifying && (
        <div className="p-4 bg-info-subtle border border-info-border rounded-lg text-info-text">
          {t('payfyio.verifyingBanner')}
        </div>
      )}

      {payfyioEnabled && payfyioDebt?.payable && payfyioDebt.amountCents ? (
        <div className="p-4 border rounded-md flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {t('payfyio.due', {
              kind: payfyioDebt.kind ?? 'renewal',
              amount: formatMoney(payfyioDebt.amountCents, payfyioDebt.currency || 'usd'),
            })}
          </p>
          <Button variant="outline" onClick={() => payWithPayfyio('debt')} disabled={payfyioBusy || payfyioVerifying || !canManage}>
            {t('payfyio.pay')}
          </Button>
        </div>
      ) : null}

      {subscription?.status === 'PAST_DUE' && subscription?.accountStatus !== 'FROZEN' && (
        <div className="p-6 bg-warning-subtle border border-warning-border rounded-md space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-warning-text shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="font-semibold text-warning-text">{t('pastDue.title')}</h3>
              <p className="text-sm text-warning-text mt-1">
                {t('pastDue.description')}
              </p>
              {subscription.retryCount && subscription.retryCount > 0 && (
                <p className="text-xs text-warning-text mt-2">
                  {t('pastDue.attempt', { count: subscription.retryCount })}
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => payInvoiceNow(oldestUnpaidInvoiceId)} disabled={payingInvoice || !canManage}>
              {payingInvoice ? t('pay.paying') : t('pay.now')}
            </Button>
            <Button
              variant="outline"
              onClick={() => setShowCardDialog(true)}
              className="border-warning text-warning-text hover:bg-warning-subtle"
            >
              {t('pastDue.updateCard')}
            </Button>
          </div>
        </div>
      )}

      {/* Current Plan */}
      <div data-tour="billing-plan" className="rounded-md border border-brand-border bg-brand-subtle p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2.5 text-lg font-semibold text-foreground"><IconTile icon={Gem} tone="gold" size="sm" />{t('currentPlan.title')}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-3xl font-semibold text-brand-text">
                {isLegacy ? t('currentPlan.grandfathered') : currentPlan?.displayName || t('currentPlan.none')}
              </span>
              {isLegacy && (
                <span className="px-2 py-0.5 text-xs bg-info-subtle text-info-text rounded-xs border border-info-border">
                  {t('currentPlan.originalTerms')}
                </span>
              )}
              {isPaid && (
                <span className="px-2 py-0.5 text-xs bg-selected text-primary rounded-xs border border-primary/20">
                  {t('currentPlan.price', { price: formatMoney(currentPlan?.priceMonthly || 0, PLAN_CURRENCY) })}
                </span>
              )}
            </div>
            {subscription?.cancelAtPeriodEnd && (subscription.nextBillingDate || subscription.currentPeriodEnd) && (
              <p className="text-sm text-warning-text mt-2">
                {t('currentPlan.movesTo', {
                  plan: PLAN_NAME.free,
                  date: formatDate((subscription.nextBillingDate || subscription.currentPeriodEnd) as string),
                })}
              </p>
            )}
            {scheduledPlan && (
              <p className="text-sm text-warning-text mt-2">
                {t('currentPlan.movesTo', { plan: scheduledPlan.displayName, date: formatDate(subscription!.scheduledPlanChange!.at) })}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {isPaid && !subscription?.cancelAtPeriodEnd && !scheduledPlan && (
              <Button variant="outline" size="sm" onClick={() => setShowPlanChange(true)} disabled={canceling || !canManage}>
                {canceling ? t('currentPlan.canceling') : t('currentPlan.cancel')}
              </Button>
            )}
            {(subscription?.cancelAtPeriodEnd || scheduledPlan) && (
              <Button size="sm" onClick={handleResume} disabled={resuming || !canManage}>
                {resuming ? t('currentPlan.resuming') : t('currentPlan.resume')}
              </Button>
            )}
          </div>
        </div>

        {currentPlan && (
          <div className="mt-4 flex flex-wrap gap-2">
            {currentPlan.features && typeof currentPlan.features === 'object' && (
              <>
                {(currentPlan.features as Record<string, boolean>).dailyBackups && (
                  <span className="px-3 py-1 text-xs bg-info-subtle text-info-text rounded-xs border border-border">
                    {t('currentPlan.dailyBackups')}
                  </span>
                )}
                {(currentPlan.features as Record<string, boolean>).prioritySupport && (
                  <span className="px-3 py-1 text-xs bg-info-subtle text-info-text rounded-xs border border-border">
                    {t('currentPlan.prioritySupport')}
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Payment Method */}
      <div className="rounded-md border bg-card p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2.5 text-lg font-semibold text-foreground"><IconTile icon={CreditCard} tone="brand" size="sm" />{t('cards.title')}</h2>
          <Button data-tour="billing-add-card" size="sm" disabled={!canManage} onClick={() => setShowCardDialog(true)}>
            <CreditCard className="w-4 h-4 mr-2" />
            {t('cards.add')}
          </Button>
        </div>
        {cards?.unavailable ? (
          <p className="text-sm text-muted-foreground">
            {canManage
              ? t('cards.unavailable')
              : t('cards.ownerOnly')}
          </p>
        ) : !cards || cards.methods.length === 0 ? (
          <p className="text-muted-foreground">
            {isPaid ? t('cards.noneOnPaidPlan') : t('cards.none')}
          </p>
        ) : (
          <ul className="divide-y">
            {cards.methods.map((m) => {
              const isLast = cards.methods.length === 1;
              const removeBlocked = isLast && !cards.lastCardRemovable;
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-4 py-3 first:pt-0 last:pb-0">
                  <div className="p-3 bg-muted rounded-lg">
                    <CreditCard className="w-6 h-6 text-muted-foreground" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-foreground font-medium">
                      {m.brand?.toUpperCase()} •••• {m.last4}
                      {m.isDefault && (
                        <span className="ml-2 px-2 py-0.5 text-xs bg-selected text-primary rounded-xs border border-primary/20">{t('cards.default')}</span>
                      )}
                    </p>
                    <p className="text-sm text-muted-foreground">{t('cards.expires', { date: [m.expMonth, m.expYear].join('/') })}</p>
                  </div>
                  <div className="ml-auto flex gap-2">
                    {!m.isDefault && (
                      <Button variant="outline" size="sm" disabled={!canManage || cardBusy !== null} onClick={() => handleSetDefaultCard(m.id)}>
                        {t('cards.makeDefault')}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canManage || cardBusy !== null || removeBlocked}
                      title={removeBlocked ? lastCardReason : undefined}
                      onClick={() => handleRemoveCard(m.id)}
                    >
                      {cardBusy === m.id ? t('cards.working') : t('cards.remove')}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {cards && cards.methods.length === 1 && !cards.lastCardRemovable && (
          <p className="mt-3 text-xs text-muted-foreground">{lastCardReason}</p>
        )}
      </div>

      {/* Card Dialog */}
      <Dialog
        open={showCardDialog}
        onOpenChange={(open) => {
          setShowCardDialog(open);
          if (!open) setPendingUpgradePlan(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{paymentMethod ? t('cardForm.titleAnother') : t('cardForm.titleFirst')}</DialogTitle>
            <DialogDescription>
              {t('cardForm.description')}
            </DialogDescription>
          </DialogHeader>
          {getStripePromise() ? (
            // No key on the language: <Elements> passes a new locale to elements.update(), while a
            // remount would drop the typed card or cut off a confirmation in progress.
            <Elements stripe={getStripePromise()} options={{ locale: stripeElementLocale(locale) }}>
              <CardForm
                teamId={activeTeamId}
                onSuccess={() => {
                  setShowCardDialog(false);
                  loadData();
                  const plan = pendingUpgradePlan;
                  setPendingUpgradePlan(null);
                  if (plan) handleOpenUpgradeDialog(plan, true);
                }}
                onCancel={() => {
                  setShowCardDialog(false);
                  setPendingUpgradePlan(null);
                }}
                autoRetryOnSuccess={subscription?.accountStatus === 'FROZEN'}
                offerMakeDefault={!!cards && cards.methods.length > 0}
              />
            </Elements>
          ) : (
            <p className="text-muted-foreground text-sm py-4">
              {t('cardForm.notConfigured', { variable: 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY' })}
            </p>
          )}
        </DialogContent>
      </Dialog>

      {/* Billing Details */}
      <div data-tour="billing-details" className="rounded-md border bg-card p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="flex items-center gap-2.5 text-lg font-semibold text-foreground"><IconTile icon={Building2} tone="info" size="sm" />{t('details.title')}</h2>
          {canManage && !editingAccount && billingAccount && (
            <Button variant="outline" size="sm" onClick={() => setEditingAccount(true)}>
              {t('details.edit')}
            </Button>
          )}
        </div>

        {canManage && (editingAccount || !billingAccount) ? (
          <form onSubmit={handleSaveBillingAccount} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.company')}</label>
                <input
                  type="text"
                  value={accountForm.companyName}
                  onChange={(e) => setAccountForm({ ...accountForm, companyName: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder={t('details.companyPlaceholder')}
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.email')}</label>
                <input
                  type="email"
                  value={accountForm.billingEmail}
                  onChange={(e) => setAccountForm({ ...accountForm, billingEmail: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="billing@example.com"
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.taxId')}</label>
                <input
                  type="text"
                  value={accountForm.taxId}
                  onChange={(e) => setAccountForm({ ...accountForm, taxId: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="EU123456789"
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.phone')}</label>
                <input
                  type="tel"
                  value={accountForm.phone}
                  onChange={(e) => setAccountForm({ ...accountForm, phone: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="+1 234 567 8900"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.address')}</label>
                <input
                  type="text"
                  value={accountForm.addressLine1}
                  onChange={(e) => setAccountForm({ ...accountForm, addressLine1: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder={t('details.addressPlaceholder')}
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.city')}</label>
                <input type="text" aria-label={t('details.field.city')} value={accountForm.city} onChange={(e) => setAccountForm({ ...accountForm, city: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.state')}</label>
                <input type="text" aria-label={t('details.field.state')} value={accountForm.state} onChange={(e) => setAccountForm({ ...accountForm, state: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.postalCode')}</label>
                <input type="text" aria-label={t('details.field.postalCode')} value={accountForm.postalCode} onChange={(e) => setAccountForm({ ...accountForm, postalCode: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">{t('details.field.country')}</label>
                <FormSelect aria-label={t('details.field.country')} value={accountForm.country} onChange={(e) => setAccountForm({ ...accountForm, country: e.target.value })} className="w-full">
                  <option value="">{t('details.selectCountry')}</option>
                  {countryOptions(accountForm.country).map(([code, name]) => (
                    <option key={code} value={code}>{name}</option>
                  ))}
                </FormSelect>
              </div>
            </div>
            <div className="flex gap-3">
              <Button type="submit" disabled={savingAccount}>
                {savingAccount ? t('details.saving') : t('details.save')}
              </Button>
              {billingAccount && (
                <Button type="button" variant="outline" onClick={() => { setAccountForm(billingAccountForm(billingAccount)); setEditingAccount(false); }}>
                  {t('details.cancel')}
                </Button>
              )}
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            {!billingAccount && <p className="text-muted-foreground">{t('details.none')}</p>}
            {billingAccount?.companyName && (
              <div><span className="text-muted-foreground">{t('details.summary.company')}</span> <span className="ml-1 text-foreground">{billingAccount.companyName}</span></div>
            )}
            {billingAccount?.billingEmail && (
              <div><span className="text-muted-foreground">{t('details.summary.email')}</span> <span className="ml-1 text-foreground">{billingAccount.billingEmail}</span></div>
            )}
            {billingAccount?.taxId && (
              <div><span className="text-muted-foreground">{t('details.summary.taxId')}</span> <span className="ml-1 text-foreground">{billingAccount.taxId}</span></div>
            )}
            {billingAccount?.phone && (
              <div><span className="text-muted-foreground">{t('details.summary.phone')}</span> <span className="ml-1 text-foreground">{billingAccount.phone}</span></div>
            )}
            {(billingAccount?.addressLine1 || billingAccount?.city) && (
              <div className="md:col-span-2">
                <span className="text-muted-foreground">{t('details.summary.address')}</span>
                <span className="ml-1 text-foreground">
                  {[billingAccount.addressLine1, billingAccount.city, billingAccount.state, billingAccount.postalCode, billingAccount.country].filter(Boolean).join(', ')}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Plan limits past 80% (only for limits that are enforced) */}
      {limits && !limits.exempt && limits.metrics.some((m) => m.mode === 'enforce' && m.level !== 'ok') && (
        <div
          role="alert"
          className={`rounded-md border p-4 text-sm ${
            limits.metrics.some((m) => m.blocking)
              ? 'border-destructive/50 bg-destructive/10 text-destructive'
              : 'border-warning/50 bg-warning/10 text-warning-text'
          }`}
        >
          <ul className="space-y-1">
            {limits.metrics
              .filter((m) => m.mode === 'enforce' && m.level !== 'ok')
              .map((m) => (
                <li key={m.metric}>
                  {t.rich(m.blocking ? `limits.refused.${m.metric}` : m.level === 'warning' ? 'limits.warning' : 'limits.grace', {
                    metric: (words) => <strong>{words}</strong>,
                    name: m.label,
                    percent: m.percent ?? 0,
                  })}
                </li>
              ))}
          </ul>
          <p className="mt-2">{t('limits.upgradeHint')}</p>
        </div>
      )}

      {/* Usage has its own page in the sidebar */}
      <div data-tour="billing-usage" className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-card p-4">
        <div>
          <h2 className="text-title-sm text-foreground">{t('usage.title')}</h2>
          <p className="text-caption font-normal text-muted-foreground">{t('usage.description')}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => router.push('/dashboard/usage')}>{t('usage.view')}</Button>
      </div>

      {/* Functions: calls per project against the plan limit; hidden while Functions is closed. Not billed (hard stop). */}
      {activeTeamId && <FunctionsUsageCard teamId={activeTeamId} />}

      {/* Project costs */}
      <ProjectCostsPanel
        report={projectCosts}
        teamUsage={usage ? { apiRequests: usage.apiRequestsMonth, bandwidthBytes: parseInt(usage.bandwidthMonth || '0', 10) } : null}
      />

      {/* Plans */}
      {!isLegacy && !isEnterprise && (
        <div id="plans" data-tour="billing-plans" className="scroll-mt-20">
          <h2 className="mb-4 flex items-center gap-2.5 text-lg font-semibold text-foreground">
            <IconTile icon={Rocket} tone="gold" size="sm" />
            {isFree ? t('plans.titleUpgrade') : t('plans.title')}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {plans.map((plan) => {
              const isCurrent = currentPlan?.name === plan.name;
              const currentPrice = currentPlan?.priceMonthly || 0;
              const canUpgrade = !isCurrent && plan.priceMonthly > currentPrice;

              return (
                <div
                  key={plan.id}
                  className={`rounded-md border bg-card p-6 transition-colors ${
                    isCurrent ? 'border-primary ring-1 ring-primary/20' : 'hover:border-primary/40'
                  }`}
                >
                  <div className="flex justify-between items-start">
                    <h3 className="text-lg font-semibold text-foreground">{plan.displayName}</h3>
                    {isCurrent && (
                      <span className="px-2 py-0.5 text-xs bg-selected text-primary rounded-xs">{t('plans.current')}</span>
                    )}
                  </div>
                  <div className="mt-2">
                    {t.rich('plans.price', {
                      price: formatMoney(plan.priceMonthly, PLAN_CURRENCY),
                      amount: (words) => <span className="text-3xl font-semibold text-foreground">{words}</span>,
                      period: (words) => <span className="text-muted-foreground">{words}</span>,
                    })}
                  </div>
                  <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxProjects === null ? t('plans.projectsUnlimited') : t('plans.projects', { count: plan.maxProjects })}</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxStorageBytes === null ? t('plans.storageUnlimited') : t('plans.storage', { size: formatUsageSize(plan.maxStorageBytes) })}</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxTeamMembers === null ? t('plans.membersUnlimited') : t('plans.members', { count: plan.maxTeamMembers })}</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxDbSizeBytes === null ? t('plans.databaseUnlimited') : t('plans.database', { size: formatUsageSize(plan.maxDbSizeBytes) })}</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxApiRequests === null ? t('plans.apiRequestsUnlimited') : t('plans.apiRequests', { count: plan.maxApiRequests })}</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxBandwidthBytes === null ? t('plans.bandwidthUnlimited') : t('plans.bandwidth', { size: formatUsageSize(plan.maxBandwidthBytes) })}</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxMau === null ? t('plans.activeUsersUnlimited') : t('plans.activeUsers', { count: plan.maxMau })}</li>
                    {(plan.dedicatedDb || plan.dedicatedStorage) && <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{t('plans.sharedInfrastructure')}</li>}
                  </ul>
                  {canUpgrade && (
                    <Button
                      className="mt-6 w-full"
                      variant="default"
                      onClick={() => handleOpenUpgradeDialog(plan)}
                      disabled={changingPlan === plan.name}
                    >
                      {changingPlan === plan.name ? t('plans.changing') : t('plans.upgrade')}
                    </Button>
                  )}
                  {isCurrent && (
                    <div className="mt-6 w-full py-2 text-center text-sm text-muted-foreground">{t('plans.yours')}</div>
                  )}
                  {isCurrent && isPaid && !subscription?.cancelAtPeriodEnd && !scheduledPlan && (
                    <Button
                      className="mt-2 w-full"
                      variant="destructive"
                      onClick={() => setShowPlanChange(true)}
                      disabled={!canManage}
                    >
                      {t('plans.cancel')}
                    </Button>
                  )}
                  {!isCurrent && plan.name === 'free' && isPaid && !subscription?.cancelAtPeriodEnd && (
                    <Button className="mt-6 w-full" variant="outline" onClick={handleOpenDowngrade} disabled={!canManage}>
                      {t('plans.downgrade', { plan: PLAN_NAME.free })}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            {t.rich(plans.length ? 'plans.moreLimits' : 'plans.moreLimitsAnyPlan', {
              plan: plans[plans.length - 1]?.displayName ?? '',
              enterprise: PLAN_NAME.enterprise,
              link: (words) => (
                <a href={ENTERPRISE_CONTACT_HREF} target="_blank" rel="noopener noreferrer" className="text-link underline-offset-4 hover:underline">
                  {words}
                </a>
              ),
            })}
          </p>
        </div>
      )}
      {isEnterprise && (
        <div className="rounded-md border bg-card p-6 text-sm text-muted-foreground">
          {t.rich('plans.onEnterprise', {
            plan: PLAN_NAME.enterprise,
            link: (words) => (
              <a href={ENTERPRISE_CONTACT_HREF} target="_blank" rel="noopener noreferrer" className="text-link underline-offset-4 hover:underline">{words}</a>
            ),
          })}
        </div>
      )}

      {/* Student / education discount */}
      <div className="rounded-md border bg-card p-6">
        <h2 className="mb-1 flex items-center gap-2.5 text-lg font-semibold text-foreground"><IconTile icon={GraduationCap} tone="success" size="sm" />{t('student.title')}</h2>
        <p className="text-sm text-muted-foreground mb-4">
          {t.rich('student.description', {
            example: 'name@university.edu',
            code: (words) => <code className="text-xs">{words}</code>,
          })}
        </p>
        {((subscription as any)?.studentDiscountPercent ?? 0) > 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success-text">
            <Check className="h-4 w-4 shrink-0" />
            <span>
              {(subscription as any).studentVerifiedEmail
                ? t('student.activeFor', { percent: (subscription as any).studentDiscountPercent, email: (subscription as any).studentVerifiedEmail })
                : t('student.active', { percent: (subscription as any).studentDiscountPercent })}
            </span>
          </div>
        ) : (
          <>
            {studentStep === 'email' ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="email"
                  value={studentEmail}
                  onChange={(e) => setStudentEmail(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleRequestStudentOtp(); }}
                  placeholder="your.name@university.edu"
                  disabled={!canManage}
                  className="h-9 flex-1 rounded-md border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
                />
                <Button onClick={handleRequestStudentOtp} disabled={!canManage || verifyingStudent || !studentEmail.trim()}>
                  {verifyingStudent ? t('student.sending') : t('student.send')}
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  {t.rich('student.enterCode', {
                    email: studentEmail,
                    address: (words) => <span className="font-medium text-foreground">{words}</span>,
                  })}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    inputMode="numeric"
                    maxLength={6}
                    value={studentCode}
                    onChange={(e) => setStudentCode(e.target.value.replace(/\D/g, ''))}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleConfirmStudentOtp(); }}
                    placeholder="123456"
                    className="h-9 flex-1 rounded-md border bg-background px-3 text-sm tracking-[0.3em] focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  <Button onClick={handleConfirmStudentOtp} disabled={verifyingStudent || studentCode.length < 6}>
                    {verifyingStudent ? t('student.verifying') : t('student.verify')}
                  </Button>
                </div>
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline"
                  onClick={() => { setStudentStep('email'); setStudentCode(''); setStudentResult(null); }}
                >
                  {t('student.otherEmail')}
                </button>
              </div>
            )}
            {studentResult && (
              <div className={`mt-3 flex items-center gap-2 text-sm ${studentResult.ok ? 'text-success-text' : 'text-destructive'}`}>
                {studentResult.ok ? <Check className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                <span>{studentResult.message}</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* Invoices */}
      <div data-tour="billing-invoices" className="rounded-md border bg-card p-6">
        <h2 className="mb-4 flex items-center gap-2.5 text-lg font-semibold text-foreground"><IconTile icon={Receipt} tone="brand" size="sm" />{t('invoices.title')}</h2>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('invoices.none')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="pb-3 pr-4 font-medium">{t('invoices.column.date')}</th>
                  <th className="pb-3 pr-4 font-medium">{t('invoices.column.invoice')}</th>
                  <th className="pb-3 pr-4 font-medium">{t('invoices.column.period')}</th>
                  <th className="pb-3 pr-4 font-medium">{t('invoices.column.amount')}</th>
                  <th className="pb-3 pr-4 font-medium">{t('invoices.column.outstanding')}</th>
                  <th className="pb-3 pr-4 font-medium">{t('invoices.column.status')}</th>
                  <th className="pb-3 font-medium">{t('invoices.column.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => {
                  const outstanding = Math.max(inv.amountDue - inv.amountPaid, 0);
                  return (
                    <tr
                      key={inv.id}
                      className="border-b last:border-0 align-top cursor-pointer hover:bg-muted/50 transition-colors"
                      onClick={() => setSelectedInvoice(inv)}
                    >
                      <td className="py-3 pr-4 text-foreground">
                        {formatDateTime(inv.createdAt)}
                      </td>
                      <td className="py-3 pr-4 text-link hover:underline">
                        {inv.stripeInvoiceId || inv.id.slice(0, 8)}
                      </td>
                      <td className="py-3 pr-4 text-muted-foreground">
                        {inv.periodStart && inv.periodEnd
                          ? t('invoices.period', { start: formatDate(inv.periodStart), end: formatDate(inv.periodEnd) })
                          : t('invoices.noPeriod')}
                      </td>
                      <td className="py-3 pr-4 text-foreground">
                        <div className="font-medium">{formatMoney(inv.amountDue, inv.currency)}</div>
                        <div className="text-xs text-muted-foreground">
                          {t('invoices.paid', { amount: formatMoney(inv.amountPaid, inv.currency) })}
                        </div>
                      </td>
                      <td className="py-3 pr-4">
                        <span className={outstanding > 0 ? 'text-warning-text' : 'text-success-text'}>
                          {formatMoney(outstanding, inv.currency)}
                        </span>
                      </td>
                      <td className="py-3 pr-4">
                        <span className={`px-2 py-0.5 text-xs rounded-xs ${invoiceStatusBadge(inv.status)}`}>
                          {statusLabel(inv.status)}
                        </span>
                      </td>
                      <td className="py-3">
                        <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                          {outstanding > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()) && (
                            <Button size="sm" disabled={payingInvoice} onClick={() => payInvoiceNow(inv.id)}>
                              {payingInvoice ? t('pay.paying') : t('pay.now')}
                            </Button>
                          )}
                          {paypalEnabled && outstanding > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()) && (
                            <Button size="sm" variant="outline" disabled={payingInvoice} onClick={() => payInvoiceWithPayPal(inv.id)}>
                              {t('pay.payPal')}
                            </Button>
                          )}
                          {payfyioEnabled && outstanding > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()) && (
                            <Button size="sm" variant="outline" disabled={payingInvoice || payfyioBusy || payfyioVerifying} onClick={() => payWithPayfyio({ invoiceId: inv.id })}>
                              {t('payfyio.pay')}
                            </Button>
                          )}
                          <button
                            type="button"
                            className="text-link hover:underline"
                            onClick={(e) => { e.stopPropagation(); downloadInvoicePdf(inv, 'invoice'); }}
                          >
                            {t('invoices.invoice')}
                          </button>
                          {inv.amountPaid > 0 && (
                            <button
                              type="button"
                              className="text-link hover:underline"
                              onClick={(e) => { e.stopPropagation(); downloadInvoicePdf(inv, 'receipt'); }}
                            >
                              {t('invoices.receipt')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="text-link hover:underline"
                            onClick={(e) => { e.stopPropagation(); setSelectedInvoice(inv); }}
                          >
                            {t('invoices.details')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Invoice Detail Dialog */}
      <PlanChangeDialog
        open={showPlanChange}
        onOpenChange={setShowPlanChange}
        teamId={activeTeamId}
        plans={plans}
        currentPlan={currentPlan ?? null}
        onUpgrade={(plan) => handleOpenUpgradeDialog(plan as Plan)}
        onMoveToFree={handleOpenDowngrade}
        onChanged={loadData}
      />

      <Dialog open={!!selectedInvoice} onOpenChange={(open) => { if (!open) setSelectedInvoice(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('invoice.title')}</DialogTitle>
            <DialogDescription>
              {selectedInvoice?.stripeInvoiceId || selectedInvoice?.id.slice(0, 8)}
            </DialogDescription>
          </DialogHeader>
          {selectedInvoice && (() => {
            const outstanding = Math.max(selectedInvoice.amountDue - selectedInvoice.amountPaid, 0);
            return (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <p className="text-muted-foreground">{t('invoice.status')}</p>
                    <span className={`inline-block mt-1 px-2 py-0.5 text-xs rounded-xs ${invoiceStatusBadge(selectedInvoice.status)}`}>
                      {statusLabel(selectedInvoice.status)}
                    </span>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{t('invoice.date')}</p>
                    <p className="font-medium text-foreground">{formatDateTime(selectedInvoice.createdAt)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{t('invoice.id')}</p>
                    <p className="font-mono text-xs text-foreground break-all">{selectedInvoice.stripeInvoiceId || selectedInvoice.id}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{t('invoice.period')}</p>
                    <p className="text-foreground">
                      {selectedInvoice.periodStart && selectedInvoice.periodEnd
                        ? t('invoices.period', { start: formatDate(selectedInvoice.periodStart), end: formatDate(selectedInvoice.periodEnd) })
                        : t('invoices.noPeriod')}
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border p-4 space-y-3">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{t('invoice.due')}</span>
                    <span className="font-medium text-foreground">{formatMoney(selectedInvoice.amountDue, selectedInvoice.currency)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{t('invoice.paid')}</span>
                    <span className="font-medium text-success-text">{formatMoney(selectedInvoice.amountPaid, selectedInvoice.currency)}</span>
                  </div>
                  <div className="border-t pt-2">
                    <div className="flex justify-between text-sm">
                      <span className="font-medium text-foreground">{t('invoice.outstanding')}</span>
                      <span className={`font-semibold ${outstanding > 0 ? 'text-warning-text' : 'text-success-text'}`}>
                        {formatMoney(outstanding, selectedInvoice.currency)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => downloadInvoicePdf(selectedInvoice, 'invoice')}>
                    {t('invoice.downloadInvoice')}
                  </Button>
                  {selectedInvoice.amountPaid > 0 && (
                    <Button size="sm" onClick={() => downloadInvoicePdf(selectedInvoice, 'receipt')}>
                      {t('invoice.downloadReceipt')}
                    </Button>
                  )}
                  {selectedInvoice.invoiceUrl && (
                    <a href={selectedInvoice.invoiceUrl} target="_blank" rel="noopener noreferrer">
                      <Button variant="ghost" size="sm">{t('invoice.viewOnStripe')}</Button>
                    </a>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t.rich('invoice.explanation', { strong: (words) => <strong>{words}</strong> })}
                </p>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Upgrade Confirmation Dialog */}
      <Dialog
        open={showUpgradeDialog}
        onOpenChange={(open) => {
          setShowUpgradeDialog(open);
          if (!open) {
            previews.next();
            setUpgradeTargetPlan(null);
            setUpgradePreview(null);
            setLoadingUpgradePreview(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('upgrade.title')}</DialogTitle>
            <DialogDescription>
              {t('upgrade.description')}
            </DialogDescription>
          </DialogHeader>

          {loadingUpgradePreview && (
            <div className="space-y-2 py-2 text-sm text-muted-foreground">
              <div className="h-4 w-48 rounded bg-muted" />
              <div className="h-4 w-64 rounded bg-muted" />
              <div className="h-20 w-full rounded bg-muted" />
            </div>
          )}

          {!loadingUpgradePreview && upgradePreview && (
            <div className="space-y-4">
              <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t('upgrade.currentPlan')}</span>
                  <span className="font-medium text-foreground">
                    {t('upgrade.planPrice', { plan: upgradePreview.currentPlan.displayName, price: formatMoney(upgradePreview.currentPlan.priceMonthly, upgradePreview.currency) })}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-muted-foreground">{t('upgrade.newPlan')}</span>
                  <span className="font-medium text-foreground">
                    {t('upgrade.planPrice', { plan: upgradePreview.targetPlan.displayName, price: formatMoney(upgradePreview.targetPlan.priceMonthly, upgradePreview.currency) })}
                  </span>
                </div>
              </div>

              {/* Billing Breakdown */}
              <div className="rounded-lg border bg-card p-4 space-y-2 text-sm">
                <h4 className="font-medium text-foreground">{t('upgrade.breakdown')}</h4>
                {upgradePreview.lines.filter((line) => !(line.proration && line.amount === 0)).map((line, idx) => (
                  <div key={idx} className="flex items-center justify-between py-1">
                    <span className={line.proration ? 'text-muted-foreground' : 'text-foreground'}>
                      {line.description}
                    </span>
                    <span className={line.proration ? 'text-success-text' : 'text-foreground'}>
                      {line.proration ? '-' : ''}{formatMoney(line.amount, upgradePreview.currency)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border bg-success-subtle p-4 text-sm">
                <p className="text-muted-foreground">{t('upgrade.dueToday')}</p>
                <p className="mt-1 text-3xl font-semibold text-foreground">
                  {formatMoney(upgradePreview.dueNow, upgradePreview.currency)}
                </p>
                {!isFree && (upgradePreview.prorationCredit ?? 0) > 0 && (
                  <p className="mt-2 text-xs text-success-text">
                    {t('upgrade.credit', { amount: formatMoney(upgradePreview.prorationCredit ?? 0, upgradePreview.currency) })}
                  </p>
                )}
                {upgradePreview.nextPaymentAt && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('upgrade.nextDate', { date: formatDate(upgradePreview.nextPaymentAt) })}
                  </p>
                )}
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <p>
                  {t('upgrade.warning', { amount: formatMoney(upgradePreview.dueNow, upgradePreview.currency) })}
                </p>
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setShowUpgradeDialog(false);
                    setUpgradeTargetPlan(null);
                    setUpgradePreview(null);
                  }}
                >
                  {t('upgrade.cancel')}
                </Button>
                <Button
                  onClick={() => upgradeTargetPlan && handleChangePlan(upgradeTargetPlan.name)}
                  disabled={!upgradeTargetPlan || changingPlan === upgradeTargetPlan.name}
                >
                  {changingPlan === upgradeTargetPlan?.name ? t('upgrade.upgrading') : t('upgrade.confirm')}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Move to Free: three steps, each with what blocks it */}
      <Dialog
        open={showDowngradeDialog}
        onOpenChange={(open) => {
          setShowDowngradeDialog(open);
          if (!open) setDowngradePreview(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('downgrade.title', { plan: PLAN_NAME.free })}</DialogTitle>
            <DialogDescription>{t('downgrade.description')}</DialogDescription>
          </DialogHeader>
          {loadingDowngrade && <div className="h-32 w-full rounded bg-muted" />}
          {!loadingDowngrade && downgradePreview && (
            <div className="space-y-4 text-sm">
              <ol className="space-y-3">
                {downgradePreview.steps.map((step) => ({ step, text: downgradeStepText(step, downgradePreview, tDowngrade) })).map(({ step, text }, i) => (
                  <li key={step.key} className="flex gap-3">
                    {step.status === 'done' ? (
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-success-text" />
                    ) : step.status === 'blocked' ? (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                    ) : (
                      <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <div>
                      <p className="font-medium text-foreground">{i + 1}. {text.title}</p>
                      <p className="text-muted-foreground">{text.detail}</p>
                      {step.key === 'limits' && downgradePreview.limits.blockers.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 text-destructive">
                          {downgradePreview.limits.blockers.map((b) => (
                            <li key={b.resource}>
                              {overLimit(b)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              {downgradePreview.limits.warnings.length > 0 && (
                <div className="rounded-lg border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                  <p className="font-medium">{t('downgrade.aboveLimits', { plan: PLAN_NAME.free })}</p>
                  <ul className="mt-1 list-disc pl-5">
                    {downgradePreview.limits.warnings.map((w) => (
                      <li key={w.resource}>
                        {overLimit(w)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {downgradePreview.outstanding.droppedUpgrade > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('downgrade.droppedUpgrade')}
                </p>
              )}
              {downgradePreview.alreadyScheduled && (
                <p className="text-xs text-muted-foreground">{t('downgrade.scheduled', { plan: PLAN_NAME.free })}</p>
              )}
              <div className="flex justify-end gap-2">
                {downgradePreview.steps[0]?.status === 'blocked' && (
                  <Button variant="outline" onClick={() => { setShowDowngradeDialog(false); setShowCardDialog(true); }}>
                    {t('downgrade.addCard')}
                  </Button>
                )}
                <Button variant="outline" onClick={() => setShowDowngradeDialog(false)}>{t('downgrade.keep')}</Button>
                <Button onClick={handleConfirmDowngrade} disabled={!downgradePreview.canProceed || downgrading || !canManage}>
                  {downgrading
                    ? t('downgrade.working')
                    : downgradePreview.outstanding.total > 0
                      ? t('downgrade.payAndConfirm', {
                          amount: formatMoney(downgradePreview.outstanding.total, downgradePreview.currency),
                          plan: PLAN_NAME.free,
                        })
                      : t('downgrade.confirm', { plan: PLAN_NAME.free })}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
