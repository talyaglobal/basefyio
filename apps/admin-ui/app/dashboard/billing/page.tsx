'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CreditCard, Check, AlertTriangle, Circle, XCircle } from 'lucide-react';
// `/pure` does not inject the third-party script on import; it loads only when
// loadStripe() is called, which happens the first time the card form opens (#151).
import { loadStripe } from '@stripe/stripe-js/pure';
import { Elements, CardNumberElement, CardExpiryElement, CardCvcElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { toast } from 'sonner';
import { api, type DowngradePreview, type SavedCards } from '@/lib/api';
import { useDashboard, orgPath } from '../layout';
import { CARDS_CHANGED_EVENT } from '@/lib/card-gate';
import { AllOrganizationsBilling } from '@/components/all-organizations-billing';
import { billingEntry, formatMoney, invoiceStatusLabel, isBillingActionQuery } from '@/lib/billing-summary';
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
import { formatDate, formatDateTime } from '@/lib/format';
import { openPayfyioCheckout, payfyioStatusMessage, readPayfyioReturn } from '@/lib/payfyio-checkout';
import { ENTERPRISE_CONTACT_HREF, blockedSentence, enforcementSentence } from '@/lib/plan-resources';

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

function formatBytes(bytesStr: string | number | null): string {
  if (!bytesStr) return '0 B';
  const bytes = typeof bytesStr === 'string' ? parseInt(bytesStr, 10) : bytesStr;
  if (bytes === 0) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${sizes[i]}`;
}

function formatNumber(n: number | null): string {
  if (n === null) return 'Unlimited';
  return n.toLocaleString('en-US');
}

function invoiceStatusBadge(status: string) {
  const normalized = (status || '').toLowerCase();
  if (normalized === 'paid') return 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400';
  if (normalized === 'payment_failed' || normalized === 'uncollectible' || normalized === 'unpaid')
    return 'bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400';
  if (normalized === 'open' || normalized === 'draft') return 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400';
  return 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300';
}

function UsageMeter({
  label,
  current,
  max,
  format = 'number',
}: {
  label: string;
  current: number;
  max: number | null;
  format?: 'number' | 'bytes';
}) {
  const percentage = max ? Math.min((current / max) * 100, 100) : 0;
  const isNearLimit = max ? percentage >= 80 : false;
  const isAtLimit = max ? percentage >= 100 : false;

  return (
    <div className="space-y-2">
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className={isAtLimit ? 'text-destructive' : isNearLimit ? 'text-amber-500' : 'text-foreground'}>
          {format === 'bytes' ? formatBytes(current) : formatNumber(current)}
          {' / '}
          {max === null ? 'Unlimited' : format === 'bytes' ? formatBytes(max) : formatNumber(max)}
        </span>
      </div>
      {max !== null && (
        <div className="h-2 bg-muted rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${
              isAtLimit ? 'bg-destructive' : isNearLimit ? 'bg-amber-500' : 'bg-primary'
            }`}
            style={{ width: `${percentage}%` }}
          />
        </div>
      )}
      {isAtLimit && (
        <p className="text-xs text-destructive">
          Limit reached.{' '}
          <a href="#plans" className="font-medium underline underline-offset-2">
            See plans
          </a>{' '}
          to raise it.
        </p>
      )}
    </div>
  );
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
      if (!cardElement) throw new Error('Card element not found');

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
            ? 'We could not start the card setup. Please refresh the page and try again.'
            : stripeError.message || 'Card verification failed',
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
          toast.info('Payment method updated. Retrying payment...');
          try {
            const result = await api.billing.retryPayment(teamId, setupIntent.payment_method as string);
            if (result.success) {
              toast.success('Payment successful! Your account is now active.');
            } else {
              toast.error('Payment retry failed. Please contact support.');
            }
          } catch (retryErr: any) {
            toast.error(retryErr.message || 'Payment retry failed');
          }
        } else {
          toast.success('Payment method added');
        }
        
        onSuccess();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to save card');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Card number</label>
          <div className="rounded-lg border bg-background px-3 py-3">
            <CardNumberElement options={{ style: cardStyle, showIcon: true, placeholder: '1234 1234 1234 1234' }} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Expiration date</label>
            <div className="rounded-lg border bg-background px-3 py-3">
              <CardExpiryElement options={{ style: cardStyle }} />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Security code</label>
            <div className="rounded-lg border bg-background px-3 py-3">
              <CardCvcElement options={{ style: cardStyle, placeholder: 'CVC' }} />
            </div>
          </div>
        </div>
      </div>
      {offerMakeDefault && !autoRetryOnSuccess && (
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
          Make this my default card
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
          Cancel
        </Button>
        <Button type="submit" disabled={saving || !stripe}>
          {saving ? 'Saving...' : 'Save Card'}
        </Button>
      </div>
    </form>
  );
}

// ── Main Page ───────────────────────────────────────────

// ISO 3166-1 alpha-2 codes. Intl also names retired codes (DD, FX, SU, YU, ...) that repeat a
// current country under the same name, so the list is fixed instead of probing Intl.
const ISO_COUNTRY_CODES = 'AF AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BQ BA BW BV BR IO BN BG BF BI CV KH CM CA KY CF TD CL CN CX CC CO KM CG CD CK CR CI HR CU CW CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF TF GA GM GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA RE RO RU RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS SS ES LK SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TN TR TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG VI WF EH YE ZM ZW'.split(' ');

// Names come from the browser's own data; each ISO code appears once.
function countryOptions(current: string): [string, string][] {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const list: [string, string][] = [];
  for (const code of ISO_COUNTRY_CODES) {
    let name: string | undefined;
    try { name = names.of(code); } catch { /* unknown to this browser */ }
    if (name && name !== code) list.push([code, name]);
  }
  list.sort((x, y) => x[1].localeCompare(y[1]));
  // An older free-text value stays visible until the owner picks a country.
  if (current && !list.some(([c]) => c === current)) list.unshift([current, current]);
  return list;
}

/**
 * /dashboard/billing follows the top bar: All organizations gets the summary. An organization
 * address always shows that organization.
 */
export default function BillingPage() {
  const { activeTeamId, viewTeamId, setViewTeamId, teams, features, featuresLoaded, refreshTeams } = useDashboard();
  const searchParams = useSearchParams();
  const pathname = usePathname() ?? '';
  const onOwnAddress = pathname === '/dashboard/billing';
  const action = isBillingActionQuery(searchParams);

  // Without the organization pages the card and payment links stay on this address, and lose
  // their query once handled: move the top bar to the organization they belong to.
  const activeTeam = teams.find((t) => t.id === activeTeamId);
  const hasOwnPage = features.organizations_ui && !!activeTeam?.publicId;
  useEffect(() => {
    if (onOwnAddress && action && viewTeamId === 'all' && featuresLoaded && !hasOwnPage) setViewTeamId(activeTeamId);
  }, [onOwnAddress, action, viewTeamId, featuresLoaded, hasOwnPage, activeTeamId, setViewTeamId]);

  const entry = onOwnAddress
    ? billingEntry({ viewTeamId, activeTeamId, organizationCount: teams.length, action })
    : 'organization';
  if (entry === 'summary') return <AllOrganizationsBilling />;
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
            Reload billing
          </Button>
        </div>
      </div>
    );
  }
  return <OrganizationBillingPage />;
}

function OrganizationBillingPage() {
  const { activeTeamId, refreshKey, teams, features, featuresLoaded } = useDashboard();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? '';

  // With the organization pages on, /dashboard/billing is the old address of
  // the active organization's billing page (Stripe still returns here):
  // forward there with the query string, so the success banner survives.
  useEffect(() => {
    if (!featuresLoaded || !features.organizations_ui || pathname !== '/dashboard/billing') return;
    const team = teams.find((t) => t.id === activeTeamId);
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
  const [accountForm, setAccountForm] = useState({
    companyName: '',
    billingEmail: '',
    taxId: '',
    phone: '',
    addressLine1: '',
    city: '',
    state: '',
    postalCode: '',
    country: '',
  });

  const loadData = useCallback(async () => {
    if (!activeTeamId) return;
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
      setLoading(false);
    }
  }, [activeTeamId, refreshKey]);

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
    api.billing.payfyioDebt(activeTeamId).then(setPayfyioDebt).catch(() => setPayfyioDebt(null));
  }, [payfyioEnabled, activeTeamId, refreshKey]);

  // Poll until the webhook has settled the payment; the browser events never mark anything paid.
  const verifyPayfyio = useCallback(
    (target: { invoiceId: string } | 'debt') => {
      if (!activeTeamId) return;
      if (payfyioPoll.current) clearTimeout(payfyioPoll.current);
      setPayfyioVerifying(true);
      let tries = 0;
      const tick = async () => {
        tries++;
        let done = false;
        try {
          if (target === 'debt') {
            const d = await api.billing.payfyioDebt(activeTeamId);
            setPayfyioDebt(d);
            done = !d.payable;
          } else {
            const list = await api.billing.invoices(activeTeamId);
            done = (list || []).some((i: any) => i.id === target.invoiceId && (i.status || '').toLowerCase() === 'paid');
          }
        } catch {
          // A transient error is simply the next try.
        }
        if (done) {
          setPayfyioVerifying(false);
          toast.success('Payment received');
          loadData();
          return;
        }
        if (tries >= 15) {
          setPayfyioVerifying(false);
          toast.info('Your payment is still being verified. Refresh this page in a few minutes.');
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
            toast.error(payfyioStatusMessage(detail?.status || 'failed').text);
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
          toast.error('The Payfyio checkout could not be loaded. Please try again.');
        },
        onClose: () => {
          payfyioClose.current = null;
          setPayfyioBusy(false);
          if (attempted) verifyPayfyio(target);
        },
      });
    } catch (err: any) {
      toast.error(err.message || 'Could not start the Payfyio payment');
      setPayfyioBusy(false);
    }
  }

  // Back from a Payfyio redirect: show the status (display only), reload, clean the URL.
  useEffect(() => {
    if (!activeTeamId || !featuresLoaded || payfyioHandled.current) return;
    const back = readPayfyioReturn(searchParams);
    if (!back) return;
    const team = teams.find((t) => t.id === activeTeamId);
    // As for PayPal: the old address forwards to the organization page with this query string.
    if (features.organizations_ui && team?.publicId && pathname === '/dashboard/billing') return;
    payfyioHandled.current = true;
    const msg = payfyioStatusMessage(back.status);
    if (msg.tone === 'error') toast.error(msg.text);
    else toast.info(msg.text);
    loadData();
    router.replace(pathname);
  }, [searchParams, activeTeamId, featuresLoaded, features.organizations_ui, teams, pathname, router, loadData]);

  // PayPal sends the customer back with ?paypal=return&token=<order id>: capture, report, clean the URL.
  useEffect(() => {
    const flow = searchParams.get('paypal');
    if (!flow || !activeTeamId || !featuresLoaded || paypalHandled.current) return;
    const team = teams.find((t) => t.id === activeTeamId);
    // The old address forwards to the organization page with this query string; handle it there.
    if (features.organizations_ui && team?.publicId && pathname === '/dashboard/billing') return;
    paypalHandled.current = true;
    const orderId = searchParams.get('token');
    const clean = () => router.replace(pathname);
    if (flow !== 'return' || !orderId) {
      toast.info('PayPal payment cancelled. You have not been charged.');
      clean();
      return;
    }
    api.billing
      .capturePayPal(activeTeamId, orderId)
      .then((r) => (r.success ? toast.success('Payment successful') : toast.error(r.message || 'PayPal payment failed')))
      .catch((err: any) => toast.error(err.message || 'PayPal payment failed'))
      .finally(() => {
        loadData();
        clean();
      });
  }, [searchParams, activeTeamId, featuresLoaded, features.organizations_ui, teams, pathname, router, loadData]);

  useEffect(() => {
    if (billingAccount) {
      setAccountForm({
        companyName: billingAccount.companyName || '',
        billingEmail: billingAccount.billingEmail || '',
        taxId: billingAccount.taxId || '',
        phone: billingAccount.phone || '',
        addressLine1: billingAccount.addressLine1 || '',
        city: billingAccount.city || '',
        state: billingAccount.state || '',
        postalCode: billingAccount.postalCode || '',
        country: billingAccount.country || '',
      });
    }
  }, [billingAccount]);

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
  }, [activeTeamId]);

  const handleRequestStudentOtp = async () => {
    if (!activeTeamId || !studentEmail.trim()) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(studentEmail.trim())) {
      setStudentResult({ ok: false, message: 'Enter a valid email address.' });
      return;
    }
    setVerifyingStudent(true);
    setStudentResult(null);
    try {
      const res = await api.billing.requestStudentOtp(activeTeamId, studentEmail.trim());
      if (res.otpSent) {
        setStudentStep('code');
        setStudentResult({ ok: true, message: res.message });
      } else {
        setStudentResult({ ok: false, message: res.message });
      }
    } catch (err: any) {
      setStudentResult({ ok: false, message: err.message || 'Could not send code' });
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
      setStudentResult({ ok: res.verified, message: res.message });
      if (res.verified) {
        toast.success(res.message);
        setStudentStep('email');
        setStudentCode('');
        loadData();
      }
    } catch (err: any) {
      setStudentResult({ ok: false, message: err.message || 'Verification failed' });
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
      toast.error(err.message || 'Could not start the PayPal payment');
      setPayingInvoice(false);
    }
  }

  // Pay an unpaid invoice with the card on file; with no card, ask for one first.
  async function payInvoiceNow() {
    if (!activeTeamId) return;
    if (!paymentMethod) { setShowCardDialog(true); return; }
    setPayingInvoice(true);
    try {
      const result = await api.billing.retryPayment(activeTeamId);
      if (result.success) toast.success('Payment successful');
      else toast.error(result.message || 'Payment failed. Please check your card.');
      await loadData();
    } catch (err: any) {
      toast.error(err.message || 'Payment failed');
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
      toast.error(err.message || `Failed to download ${kind}`);
    }
  }

  const handleChangePlan = async (planName: string) => {
    if (!activeTeamId) return;
    setChangingPlan(planName);
    try {
      await api.billing.changePlan(activeTeamId, planName);
      toast.success(`Plan changed to ${planName}`);
      setShowUpgradeDialog(false);
      setUpgradeTargetPlan(null);
      setUpgradePreview(null);
      loadData();
    } catch (err: any) {
      toast.error(err.message || 'Failed to change plan');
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
      toast.info('Add a payment method first. Your upgrade continues right after.');
      return;
    }
    setUpgradeTargetPlan(plan);
    setShowUpgradeDialog(true);
    setLoadingUpgradePreview(true);
    setUpgradePreview(null);
    try {
      const preview = await api.billing.previewPlanChange(activeTeamId, plan.name);
      setUpgradePreview(preview);
    } catch (err: any) {
      setShowUpgradeDialog(false);
      setUpgradeTargetPlan(null);
      if (err.code === 'card_required') {
        setPendingUpgradePlan(plan);
        setShowCardDialog(true);
        toast.info(err.message);
        return;
      }
      toast.error(err.message || 'Failed to load upgrade preview');
    } finally {
      setLoadingUpgradePreview(false);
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
      toast.error(err.message || 'Could not check the move to Free');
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
      toast.success(res.message);
      setShowDowngradeDialog(false);
      setDowngradePreview(null);
      loadData();
    } catch (err: any) {
      toast.error(err.message || 'Could not move to Free');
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
      toast.success('Default card updated');
      loadData();
    } catch (err: any) {
      toast.error(err.message || 'Could not change the default card');
    } finally {
      setCardBusy(null);
    }
  };

  const handleRemoveCard = async (id: string) => {
    if (!activeTeamId) return;
    if (!window.confirm('Remove this card?')) return;
    setCardBusy(id);
    try {
      await api.billing.removePaymentMethod(activeTeamId, id);
      toast.success('Card removed');
      loadData();
    } catch (err: any) {
      toast.error(err.message || 'Could not remove the card');
    } finally {
      setCardBusy(null);
    }
  };

  const handleResume = async () => {
    if (!activeTeamId) return;
    setResuming(true);
    try {
      await api.billing.resumeSubscription(activeTeamId);
      toast.success('Subscription resumed');
      loadData();
    } catch (err: any) {
      toast.error(err.message || 'Failed to resume subscription');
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
      setBillingAccount(result);
      setEditingAccount(false);
      toast.success('Billing details saved');
    } catch (err: any) {
      toast.error(err.message || 'Failed to save billing details');
    } finally {
      setSavingAccount(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8">
        <div className="animate-pulse space-y-4">
          <div className="h-8 bg-muted rounded w-48" />
          <div className="h-64 bg-muted rounded" />
        </div>
      </div>
    );
  }

  const currentPlan = subscription?.plan;
  const isLegacy = currentPlan?.name === 'legacy';
  // Enterprise is arranged with sales: no self-serve plan changes from the Billing page.
  const isEnterprise =
    currentPlan?.name === 'enterprise' || (currentPlan as any)?.features?.enterprise === true;
  const isFree = currentPlan?.name === 'free';
  const isPaid = currentPlan && !isLegacy && !isFree;
  const scheduledPlan = subscription?.scheduledPlanChange
    ? plans.find((p) => p.name === subscription.scheduledPlanChange!.planName) ?? null
    : null;
  const canManage = subscription?.canManage !== false;

  return (
    <div className="max-w-6xl mx-auto space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground">Billing</h1>
        <p className="text-muted-foreground mt-1">Manage your subscription, usage, and invoices</p>
        {!canManage && (
          <p className="mt-2 text-sm text-amber-600 dark:text-amber-400">
            You can view billing for this team. Only the team owner can change payment or billing settings.
          </p>
        )}
        {availability && availability.monthAvailabilityPct !== null && (
          <p className="mt-2 text-xs text-muted-foreground">
            Platform availability this month:{' '}
            <span className="font-medium text-foreground">{availability.monthAvailabilityPct.toFixed(2)} %</span>
            {' · '}
            <a href={availability.statusUrl} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">
              status page
            </a>
          </p>
        )}
      </div>

      {/* Alerts */}
      {success && (
        <div className="p-4 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg text-emerald-700 dark:text-emerald-300">
          Subscription upgraded successfully! Your new plan is now active.
        </div>
      )}
      {canceled && (
        <div className="p-4 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-700 dark:text-amber-300">
          Checkout was canceled. No changes were made.
        </div>
      )}

      {/* Account Status Alerts */}
      {subscription?.accountStatus === 'FROZEN' && (
        <div className="p-6 bg-red-950/40 border border-red-800/50 rounded-xl space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-red-400 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="font-semibold text-red-200">Account Suspended</h3>
              <p className="text-sm text-red-300 mt-1">
                Your account has been suspended due to failed payment attempts. Update your payment method and retry to restore access.
              </p>
              {subscription.retryCount && subscription.retryCount > 0 && (
                <p className="text-xs text-red-400 mt-2">
                  Failed payment attempts: {subscription.retryCount}/3
                </p>
              )}
            </div>
          </div>
          <Button
            onClick={() => setShowCardDialog(true)}
            className="bg-red-600 hover:bg-red-500"
          >
            Update Payment Method & Retry
          </Button>
        </div>
      )}

      {payfyioVerifying && (
        <div className="p-4 bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 rounded-lg text-sky-700 dark:text-sky-300">
          Verifying your Payfyio payment. This page updates once the payment is confirmed.
        </div>
      )}

      {payfyioEnabled && payfyioDebt?.payable && payfyioDebt.amountCents ? (
        <div className="p-4 border rounded-xl flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {payfyioDebt.kind === 'upgrade' ? 'Your plan upgrade payment' : 'Your renewal payment'} of{' '}
            {formatMoney(payfyioDebt.amountCents, payfyioDebt.currency || 'usd')} is due. You can also pay it with Payfyio.
          </p>
          <Button variant="outline" onClick={() => payWithPayfyio('debt')} disabled={payfyioBusy || payfyioVerifying || !canManage}>
            Pay with Payfyio
          </Button>
        </div>
      ) : null}

      {subscription?.status === 'PAST_DUE' && subscription?.accountStatus !== 'FROZEN' && (
        <div className="p-6 bg-amber-950/40 border border-amber-800/50 rounded-xl space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h3 className="font-semibold text-amber-200">Payment Failed</h3>
              <p className="text-sm text-amber-300 mt-1">
                Your last payment attempt failed. Please update your payment method to avoid service interruption.
              </p>
              {subscription.retryCount && subscription.retryCount > 0 && (
                <p className="text-xs text-amber-400 mt-2">
                  Retry attempt {subscription.retryCount}/3. Account will be suspended after 3 failed attempts.
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={payInvoiceNow} disabled={payingInvoice || !canManage}>
              {payingInvoice ? 'Paying…' : 'Pay now'}
            </Button>
            <Button
              variant="outline"
              onClick={() => setShowCardDialog(true)}
              className="border-amber-600 text-amber-400 hover:bg-amber-950/50"
            >
              Update Payment Method
            </Button>
          </div>
        </div>
      )}

      {/* Current Plan */}
      <div data-tour="billing-plan" className="rounded-xl border bg-card p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-foreground">Current Plan</h2>
            <div className="flex items-center gap-3 mt-2">
              <span className="text-3xl font-bold text-foreground">
                {isLegacy ? 'Grandfathered' : currentPlan?.displayName || 'No Plan'}
              </span>
              {isLegacy && (
                <span className="px-2 py-0.5 text-xs bg-purple-100 dark:bg-purple-900/50 text-purple-700 dark:text-purple-300 rounded-full border border-purple-200 dark:border-purple-700">
                  Your original terms
                </span>
              )}
              {isPaid && (
                <span className="px-2 py-0.5 text-xs bg-primary/10 text-primary rounded-full border border-primary/20">
                  ${((currentPlan?.priceMonthly || 0) / 100).toFixed(0)}/mo
                </span>
              )}
            </div>
            {subscription?.cancelAtPeriodEnd && (subscription.nextBillingDate || subscription.currentPeriodEnd) && (
              <p className="text-sm text-amber-600 dark:text-amber-400 mt-2">
                Moves to Free on {formatDate((subscription.nextBillingDate || subscription.currentPeriodEnd) as string)}
              </p>
            )}
            {scheduledPlan && (
              <p className="text-sm text-amber-600 dark:text-amber-400 mt-2">
                Moves to {scheduledPlan.displayName} on {formatDate(subscription!.scheduledPlanChange!.at)}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {isPaid && !subscription?.cancelAtPeriodEnd && !scheduledPlan && (
              <Button variant="outline" size="sm" onClick={() => setShowPlanChange(true)} disabled={canceling || !canManage}>
                {canceling ? 'Canceling...' : 'Cancel Subscription'}
              </Button>
            )}
            {(subscription?.cancelAtPeriodEnd || scheduledPlan) && (
              <Button size="sm" onClick={handleResume} disabled={resuming || !canManage}>
                {resuming ? 'Resuming...' : 'Resume Subscription'}
              </Button>
            )}
          </div>
        </div>

        {currentPlan && (
          <div className="mt-4 flex flex-wrap gap-2">
            {currentPlan.dedicatedDb && (
              <span className="px-3 py-1 text-xs bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 rounded-full border border-emerald-200 dark:border-emerald-800">
                Dedicated Database
              </span>
            )}
            {currentPlan.dedicatedStorage && (
              <span className="px-3 py-1 text-xs bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 rounded-full border border-emerald-200 dark:border-emerald-800">
                Dedicated Storage
              </span>
            )}
            {currentPlan.features && typeof currentPlan.features === 'object' && (
              <>
                {(currentPlan.features as Record<string, boolean>).dailyBackups && (
                  <span className="px-3 py-1 text-xs bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400 rounded-full border border-blue-200 dark:border-blue-800">
                    Daily Backups
                  </span>
                )}
                {(currentPlan.features as Record<string, boolean>).prioritySupport && (
                  <span className="px-3 py-1 text-xs bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400 rounded-full border border-blue-200 dark:border-blue-800">
                    Priority Support
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Payment Method */}
      <div className="rounded-xl border bg-card p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-foreground">Payment Methods</h2>
          <Button data-tour="billing-add-card" size="sm" disabled={!canManage} onClick={() => setShowCardDialog(true)}>
            <CreditCard className="w-4 h-4 mr-2" />
            Add card
          </Button>
        </div>
        {cards?.unavailable ? (
          <p className="text-sm text-muted-foreground">
            {canManage
              ? 'Your saved cards could not be loaded right now. Refresh the page to try again.'
              : 'Saved cards are visible to the team owner only.'}
          </p>
        ) : !cards || cards.methods.length === 0 ? (
          <p className="text-muted-foreground">
            No card on file.
            {isPaid ? ' Your plan needs a card; add one to keep it active.' : ' Add a card before choosing a paid plan.'}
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
                        <span className="ml-2 px-2 py-0.5 text-xs bg-primary/10 text-primary rounded-full border border-primary/20">Default</span>
                      )}
                    </p>
                    <p className="text-sm text-muted-foreground">Expires {m.expMonth}/{m.expYear}</p>
                  </div>
                  <div className="ml-auto flex gap-2">
                    {!m.isDefault && (
                      <Button variant="outline" size="sm" disabled={!canManage || cardBusy !== null} onClick={() => handleSetDefaultCard(m.id)}>
                        Make default
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!canManage || cardBusy !== null || removeBlocked}
                      title={removeBlocked ? cards.lastCardReason ?? undefined : undefined}
                      onClick={() => handleRemoveCard(m.id)}
                    >
                      {cardBusy === m.id ? 'Working…' : 'Remove'}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {cards && cards.methods.length === 1 && !cards.lastCardRemovable && cards.lastCardReason && (
          <p className="mt-3 text-xs text-muted-foreground">{cards.lastCardReason}</p>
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
            <DialogTitle>{paymentMethod ? 'Add a card' : 'Add Payment Method'}</DialogTitle>
            <DialogDescription>
              Enter your card details. Your card will be securely saved for future billing.
            </DialogDescription>
          </DialogHeader>
          {getStripePromise() ? (
            <Elements stripe={getStripePromise()} options={{ locale: 'en' }}>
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
              Stripe is not configured. Please set NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY.
            </p>
          )}
        </DialogContent>
      </Dialog>

      {/* Billing Details */}
      <div data-tour="billing-details" className="rounded-xl border bg-card p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg font-semibold text-foreground">Billing Details</h2>
          {canManage && !editingAccount && billingAccount && (
            <Button variant="outline" size="sm" onClick={() => setEditingAccount(true)}>
              Edit
            </Button>
          )}
        </div>

        {canManage && (editingAccount || !billingAccount) ? (
          <form onSubmit={handleSaveBillingAccount} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-muted-foreground mb-1">Company Name</label>
                <input
                  type="text"
                  value={accountForm.companyName}
                  onChange={(e) => setAccountForm({ ...accountForm, companyName: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="Acme Inc."
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">Billing Email</label>
                <input
                  type="email"
                  value={accountForm.billingEmail}
                  onChange={(e) => setAccountForm({ ...accountForm, billingEmail: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="billing@example.com"
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">Tax ID / VAT Number</label>
                <input
                  type="text"
                  value={accountForm.taxId}
                  onChange={(e) => setAccountForm({ ...accountForm, taxId: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="EU123456789"
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">Phone</label>
                <input
                  type="tel"
                  value={accountForm.phone}
                  onChange={(e) => setAccountForm({ ...accountForm, phone: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="+1 234 567 8900"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm text-muted-foreground mb-1">Address</label>
                <input
                  type="text"
                  value={accountForm.addressLine1}
                  onChange={(e) => setAccountForm({ ...accountForm, addressLine1: e.target.value })}
                  className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary"
                  placeholder="123 Main St"
                />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">City</label>
                <input type="text" aria-label="City" value={accountForm.city} onChange={(e) => setAccountForm({ ...accountForm, city: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">State / Region</label>
                <input type="text" aria-label="State / Region" value={accountForm.state} onChange={(e) => setAccountForm({ ...accountForm, state: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">Postal Code</label>
                <input type="text" aria-label="Postal Code" value={accountForm.postalCode} onChange={(e) => setAccountForm({ ...accountForm, postalCode: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary" />
              </div>
              <div>
                <label className="block text-sm text-muted-foreground mb-1">Country</label>
                <select aria-label="Country" value={accountForm.country} onChange={(e) => setAccountForm({ ...accountForm, country: e.target.value })} className="w-full px-3 py-2 bg-background border rounded-lg text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary">
                  <option value="">Select a country</option>
                  {countryOptions(accountForm.country).map(([code, name]) => (
                    <option key={code} value={code}>{name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex gap-3">
              <Button type="submit" disabled={savingAccount}>
                {savingAccount ? 'Saving...' : 'Save Billing Details'}
              </Button>
              {billingAccount && (
                <Button type="button" variant="outline" onClick={() => setEditingAccount(false)}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            {!billingAccount && <p className="text-muted-foreground">No billing details on file.</p>}
            {billingAccount?.companyName && (
              <div><span className="text-muted-foreground">Company:</span> <span className="ml-1 text-foreground">{billingAccount.companyName}</span></div>
            )}
            {billingAccount?.billingEmail && (
              <div><span className="text-muted-foreground">Email:</span> <span className="ml-1 text-foreground">{billingAccount.billingEmail}</span></div>
            )}
            {billingAccount?.taxId && (
              <div><span className="text-muted-foreground">Tax ID:</span> <span className="ml-1 text-foreground">{billingAccount.taxId}</span></div>
            )}
            {billingAccount?.phone && (
              <div><span className="text-muted-foreground">Phone:</span> <span className="ml-1 text-foreground">{billingAccount.phone}</span></div>
            )}
            {(billingAccount?.addressLine1 || billingAccount?.city) && (
              <div className="md:col-span-2">
                <span className="text-muted-foreground">Address:</span>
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
          className={`rounded-xl border p-4 text-sm ${
            limits.metrics.some((m) => m.blocking)
              ? 'border-destructive/50 bg-destructive/10 text-destructive'
              : 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          }`}
        >
          <ul className="space-y-1">
            {limits.metrics
              .filter((m) => m.mode === 'enforce' && m.level !== 'ok')
              .map((m) => (
                <li key={m.metric}>
                  <strong>{m.label}:</strong> {m.percent ?? 0}% of the plan limit.{' '}
                  {m.blocking
                    ? blockedSentence(m.metric)
                    : m.level === 'warning'
                      ? 'Nothing is refused yet.'
                      : 'You are inside the 10% grace; past it, this limit is enforced.'}
                </li>
              ))}
          </ul>
          <p className="mt-2">Upgrade below to raise the limits; the change applies at once.</p>
        </div>
      )}

      {/* Usage */}
      {usage && currentPlan && (
        <div data-tour="billing-usage" className="rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold text-foreground mb-4">Usage</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <UsageMeter label="Projects" current={usage.projectCount} max={currentPlan.maxProjects} />
            <UsageMeter label="Team Members" current={usage.memberCount} max={currentPlan.maxTeamMembers} />
            <UsageMeter label="Storage" current={parseInt(usage.storageBytes || '0', 10)} max={currentPlan.maxStorageBytes ? parseInt(currentPlan.maxStorageBytes, 10) : null} format="bytes" />
            <UsageMeter label="Database Size" current={parseInt(usage.dbSizeBytes || '0', 10)} max={currentPlan.maxDbSizeBytes ? parseInt(currentPlan.maxDbSizeBytes, 10) : null} format="bytes" />
            <UsageMeter label="API Requests (this month)" current={usage.apiRequestsMonth} max={currentPlan.maxApiRequests} />
            <UsageMeter label="Bandwidth (this month)" current={parseInt(usage.bandwidthMonth || '0', 10)} max={currentPlan.maxBandwidthBytes ? parseInt(currentPlan.maxBandwidthBytes, 10) : null} format="bytes" />
            <UsageMeter label="Monthly active users" current={usage.mauCount ?? 0} max={(currentPlan as any).maxMau ?? null} />
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            Database size is measured every hour and file storage every 6 hours (and after an import); requests,
            bandwidth and monthly active users update continuously. Sizes use binary units: 1 GB = 1,024 MB =
            1,073,741,824 bytes.
            {usage.lastCalculatedAt && !Number.isNaN(Date.parse(usage.lastCalculatedAt)) && (
              <>
                {' '}Last measured{' '}
                <time dateTime={usage.lastCalculatedAt}>{new Date(usage.lastCalculatedAt).toLocaleString()}</time>.
              </>
            )}
          </p>
          {limits && !limits.exempt && (
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {limits.metrics
                .filter((m) => m.limit !== null)
                .map((m) => (
                  <li key={m.metric}>{enforcementSentence(m.metric, m.mode)}</li>
                ))}
            </ul>
          )}
        </div>
      )}

      {/* Project costs */}
      <ProjectCostsPanel
        report={projectCosts}
        teamUsage={usage ? { apiRequests: usage.apiRequestsMonth, bandwidthBytes: parseInt(usage.bandwidthMonth || '0', 10) } : null}
      />

      {/* Plans */}
      {!isLegacy && !isEnterprise && (
        <div id="plans" data-tour="billing-plans" className="scroll-mt-20">
          <h2 className="text-lg font-semibold text-foreground mb-4">
            {isFree ? 'Upgrade Your Plan' : 'Available Plans'}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {plans.map((plan) => {
              const isCurrent = currentPlan?.name === plan.name;
              const currentPrice = currentPlan?.priceMonthly || 0;
              const canUpgrade = !isCurrent && plan.priceMonthly > currentPrice;

              return (
                <div
                  key={plan.id}
                  className={`rounded-xl border bg-card p-6 transition-colors ${
                    isCurrent ? 'border-primary ring-1 ring-primary/20' : 'hover:border-primary/40'
                  }`}
                >
                  <div className="flex justify-between items-start">
                    <h3 className="text-lg font-semibold text-foreground">{plan.displayName}</h3>
                    {isCurrent && (
                      <span className="px-2 py-0.5 text-xs bg-primary/10 text-primary rounded-full">Current</span>
                    )}
                  </div>
                  <div className="mt-2">
                    <span className="text-3xl font-bold text-foreground">${(plan.priceMonthly / 100).toFixed(0)}</span>
                    <span className="text-muted-foreground">/mo</span>
                  </div>
                  <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxProjects === null ? 'Unlimited' : plan.maxProjects} projects</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxStorageBytes === null ? 'Unlimited' : formatBytes(plan.maxStorageBytes)} storage</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxTeamMembers === null ? 'Unlimited' : plan.maxTeamMembers} team members</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxDbSizeBytes === null ? 'Unlimited' : formatBytes(plan.maxDbSizeBytes)} database</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxApiRequests === null ? 'Unlimited' : formatNumber(plan.maxApiRequests)} API req/mo</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxBandwidthBytes === null ? 'Unlimited' : formatBytes(plan.maxBandwidthBytes)} bandwidth/mo</li>
                    <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />{plan.maxMau === null ? 'Unlimited' : formatNumber(plan.maxMau)} monthly active users</li>
                    {(plan.dedicatedDb || plan.dedicatedStorage) && <li className="flex items-center gap-2"><Check className="h-3.5 w-3.5 text-primary" />Shared infrastructure (dedicated compute coming soon)</li>}
                  </ul>
                  {canUpgrade && (
                    <Button
                      className="mt-6 w-full"
                      variant="default"
                      onClick={() => handleOpenUpgradeDialog(plan)}
                      disabled={changingPlan === plan.name}
                    >
                      {changingPlan === plan.name ? 'Changing...' : 'Upgrade'}
                    </Button>
                  )}
                  {isCurrent && (
                    <div className="mt-6 w-full py-2 text-center text-sm text-muted-foreground">Your current plan</div>
                  )}
                  {isCurrent && isPaid && !subscription?.cancelAtPeriodEnd && !scheduledPlan && (
                    <Button
                      className="mt-2 w-full"
                      variant="destructive"
                      onClick={() => setShowPlanChange(true)}
                      disabled={!canManage}
                    >
                      Cancel
                    </Button>
                  )}
                  {!isCurrent && plan.name === 'free' && isPaid && !subscription?.cancelAtPeriodEnd && (
                    <Button className="mt-6 w-full" variant="outline" onClick={handleOpenDowngrade} disabled={!canManage}>
                      Downgrade to Free
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            Need limits beyond {plans.length ? plans[plans.length - 1].displayName : 'these plans'}?{' '}
            <a href={ENTERPRISE_CONTACT_HREF} className="text-primary underline-offset-4 hover:underline">
              Contact us about Enterprise
            </a>
            : limits agreed for your workload, set up by our team.
          </p>
        </div>
      )}
      {isEnterprise && (
        <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">
          Your organization is on the Enterprise plan. Its limits were agreed with our team; to change them,{' '}
          <a href={ENTERPRISE_CONTACT_HREF} className="text-primary underline-offset-4 hover:underline">contact us</a>.
        </div>
      )}

      {/* Student / education discount */}
      <div className="rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold text-foreground mb-1">Student &amp; education discount</h2>
        <p className="text-sm text-muted-foreground mb-4">
          90% off for students, teachers and research assistants. Verify with your academic email
          (e.g. <code className="text-xs">name@university.edu</code>).
        </p>
        {((subscription as any)?.studentDiscountPercent ?? 0) > 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
            <Check className="h-4 w-4 shrink-0" />
            <span>
              {(subscription as any).studentDiscountPercent}% education discount is active
              {(subscription as any).studentVerifiedEmail
                ? ` (verified: ${(subscription as any).studentVerifiedEmail})`
                : ''}.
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
                  {verifyingStudent ? 'Sending…' : 'Send code'}
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Enter the 6-digit code sent to <span className="font-medium text-foreground">{studentEmail}</span>.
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
                    {verifyingStudent ? 'Verifying…' : 'Verify'}
                  </Button>
                </div>
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline"
                  onClick={() => { setStudentStep('email'); setStudentCode(''); setStudentResult(null); }}
                >
                  Use a different email
                </button>
              </div>
            )}
            {studentResult && (
              <div className={`mt-3 flex items-center gap-2 text-sm ${studentResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                {studentResult.ok ? <Check className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
                <span>{studentResult.message}</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* Invoices */}
      <div data-tour="billing-invoices" className="rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold text-foreground mb-4">Invoices</h2>
        {invoices.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No invoices yet. An invoice appears here each time your plan is charged, marked Paid or Unpaid, with a Pay now button on anything unpaid. The Project costs table above is a running estimate, not an invoice.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground border-b">
                  <th className="pb-3 pr-4 font-medium">Date</th>
                  <th className="pb-3 pr-4 font-medium">Invoice</th>
                  <th className="pb-3 pr-4 font-medium">Period</th>
                  <th className="pb-3 pr-4 font-medium">Amount</th>
                  <th className="pb-3 pr-4 font-medium">Outstanding</th>
                  <th className="pb-3 pr-4 font-medium">Status</th>
                  <th className="pb-3 font-medium">Actions</th>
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
                      <td className="py-3 pr-4 text-primary hover:underline">
                        {inv.stripeInvoiceId || inv.id.slice(0, 8)}
                      </td>
                      <td className="py-3 pr-4 text-muted-foreground">
                        {inv.periodStart && inv.periodEnd
                          ? `${formatDate(inv.periodStart)} - ${formatDate(inv.periodEnd)}`
                          : 'N/A'}
                      </td>
                      <td className="py-3 pr-4 text-foreground">
                        <div className="font-medium">{formatMoney(inv.amountDue, inv.currency)}</div>
                        <div className="text-xs text-muted-foreground">
                          Paid: {formatMoney(inv.amountPaid, inv.currency)}
                        </div>
                      </td>
                      <td className="py-3 pr-4">
                        <span className={outstanding > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}>
                          {formatMoney(outstanding, inv.currency)}
                        </span>
                      </td>
                      <td className="py-3 pr-4">
                        <span className={`px-2 py-0.5 text-xs rounded-full ${invoiceStatusBadge(inv.status)}`}>
                          {invoiceStatusLabel(inv.status)}
                        </span>
                      </td>
                      <td className="py-3">
                        <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                          {outstanding > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()) && (
                            <Button size="sm" disabled={payingInvoice} onClick={payInvoiceNow}>
                              {payingInvoice ? 'Paying…' : 'Pay now'}
                            </Button>
                          )}
                          {paypalEnabled && outstanding > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()) && (
                            <Button size="sm" variant="outline" disabled={payingInvoice} onClick={() => payInvoiceWithPayPal(inv.id)}>
                              Pay with PayPal
                            </Button>
                          )}
                          {payfyioEnabled && outstanding > 0 && ['open', 'unpaid', 'payment_failed'].includes((inv.status || '').toLowerCase()) && (
                            <Button size="sm" variant="outline" disabled={payingInvoice || payfyioBusy || payfyioVerifying} onClick={() => payWithPayfyio({ invoiceId: inv.id })}>
                              Pay with Payfyio
                            </Button>
                          )}
                          <button
                            type="button"
                            className="text-primary hover:underline"
                            onClick={(e) => { e.stopPropagation(); downloadInvoicePdf(inv, 'invoice'); }}
                          >
                            Invoice
                          </button>
                          {inv.amountPaid > 0 && (
                            <button
                              type="button"
                              className="text-primary hover:underline"
                              onClick={(e) => { e.stopPropagation(); downloadInvoicePdf(inv, 'receipt'); }}
                            >
                              Receipt
                            </button>
                          )}
                          <button
                            type="button"
                            className="text-primary hover:underline"
                            onClick={(e) => { e.stopPropagation(); setSelectedInvoice(inv); }}
                          >
                            Details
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
            <DialogTitle>Invoice Details</DialogTitle>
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
                    <p className="text-muted-foreground">Status</p>
                    <span className={`inline-block mt-1 px-2 py-0.5 text-xs rounded-full ${invoiceStatusBadge(selectedInvoice.status)}`}>
                      {invoiceStatusLabel(selectedInvoice.status)}
                    </span>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Date</p>
                    <p className="font-medium text-foreground">{formatDateTime(selectedInvoice.createdAt)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Invoice ID</p>
                    <p className="font-mono text-xs text-foreground break-all">{selectedInvoice.stripeInvoiceId || selectedInvoice.id}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">Billing Period</p>
                    <p className="text-foreground">
                      {selectedInvoice.periodStart && selectedInvoice.periodEnd
                        ? `${formatDate(selectedInvoice.periodStart)} - ${formatDate(selectedInvoice.periodEnd)}`
                        : 'N/A'}
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border p-4 space-y-3">
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Amount Due</span>
                    <span className="font-medium text-foreground">{formatMoney(selectedInvoice.amountDue, selectedInvoice.currency)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Amount Paid</span>
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">{formatMoney(selectedInvoice.amountPaid, selectedInvoice.currency)}</span>
                  </div>
                  <div className="border-t pt-2">
                    <div className="flex justify-between text-sm">
                      <span className="font-medium text-foreground">Outstanding Balance</span>
                      <span className={`font-bold ${outstanding > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                        {formatMoney(outstanding, selectedInvoice.currency)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => downloadInvoicePdf(selectedInvoice, 'invoice')}>
                    Download invoice
                  </Button>
                  {selectedInvoice.amountPaid > 0 && (
                    <Button size="sm" onClick={() => downloadInvoicePdf(selectedInvoice, 'receipt')}>
                      Download receipt
                    </Button>
                  )}
                  {selectedInvoice.invoiceUrl && (
                    <a href={selectedInvoice.invoiceUrl} target="_blank" rel="noopener noreferrer">
                      <Button variant="ghost" size="sm">View on Stripe</Button>
                    </a>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  <strong>Invoice</strong> is the bill for your records (accounting); the
                  <strong> Receipt</strong> is proof of the payment (shows the card used). On each
                  renewal the invoice is created when charged, and the receipt becomes available the
                  moment the payment succeeds.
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
            setUpgradeTargetPlan(null);
            setUpgradePreview(null);
            setLoadingUpgradePreview(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Confirm Upgrade</DialogTitle>
            <DialogDescription>
              Review prorated billing details before moving to a higher plan.
            </DialogDescription>
          </DialogHeader>

          {loadingUpgradePreview && (
            <div className="space-y-2 py-2 text-sm text-muted-foreground">
              <div className="h-4 w-48 animate-pulse rounded bg-muted" />
              <div className="h-4 w-64 animate-pulse rounded bg-muted" />
              <div className="h-20 w-full animate-pulse rounded bg-muted" />
            </div>
          )}

          {!loadingUpgradePreview && upgradePreview && (
            <div className="space-y-4">
              <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Current plan</span>
                  <span className="font-medium text-foreground">
                    {upgradePreview.currentPlan.displayName} ({formatMoney(upgradePreview.currentPlan.priceMonthly, upgradePreview.currency)}/mo)
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-muted-foreground">New plan</span>
                  <span className="font-medium text-foreground">
                    {upgradePreview.targetPlan.displayName} ({formatMoney(upgradePreview.targetPlan.priceMonthly, upgradePreview.currency)}/mo)
                  </span>
                </div>
              </div>

              {/* Billing Breakdown */}
              <div className="rounded-lg border bg-card p-4 space-y-2 text-sm">
                <h4 className="font-medium text-foreground">Billing Breakdown</h4>
                {upgradePreview.lines.filter((line) => !(line.proration && line.amount === 0)).map((line, idx) => (
                  <div key={idx} className="flex items-center justify-between py-1">
                    <span className={line.proration ? 'text-muted-foreground' : 'text-foreground'}>
                      {line.description}
                    </span>
                    <span className={line.proration ? 'text-emerald-600 dark:text-emerald-400' : 'text-foreground'}>
                      {line.proration ? '-' : ''}{formatMoney(line.amount, upgradePreview.currency)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="rounded-lg border bg-emerald-50 dark:bg-emerald-950/20 p-4 text-sm">
                <p className="text-muted-foreground">Amount Due Today</p>
                <p className="mt-1 text-3xl font-bold text-foreground">
                  {formatMoney(upgradePreview.dueNow, upgradePreview.currency)}
                </p>
                {!isFree && (upgradePreview.prorationCredit ?? 0) > 0 && (
                  <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400">
                    {formatMoney(upgradePreview.prorationCredit ?? 0, upgradePreview.currency)} credit applied from your current plan.
                  </p>
                )}
                {upgradePreview.nextPaymentAt && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Next billing date: {formatDate(upgradePreview.nextPaymentAt)}
                  </p>
                )}
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                <p>
                  Your plan will be upgraded immediately and {formatMoney(upgradePreview.dueNow, upgradePreview.currency)} will be charged to your payment method now.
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
                  Cancel
                </Button>
                <Button
                  onClick={() => upgradeTargetPlan && handleChangePlan(upgradeTargetPlan.name)}
                  disabled={!upgradeTargetPlan || changingPlan === upgradeTargetPlan.name}
                >
                  {changingPlan === upgradeTargetPlan?.name ? 'Upgrading...' : 'Confirm Upgrade'}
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
            <DialogTitle>Move to the Free plan</DialogTitle>
            <DialogDescription>Three steps, in this order. Nothing is deleted for you.</DialogDescription>
          </DialogHeader>
          {loadingDowngrade && <div className="h-32 w-full animate-pulse rounded bg-muted" />}
          {!loadingDowngrade && downgradePreview && (
            <div className="space-y-4 text-sm">
              <ol className="space-y-3">
                {downgradePreview.steps.map((step, i) => (
                  <li key={step.key} className="flex gap-3">
                    {step.status === 'done' ? (
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    ) : step.status === 'blocked' ? (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                    ) : (
                      <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <div>
                      <p className="font-medium text-foreground">{i + 1}. {step.title}</p>
                      <p className="text-muted-foreground">{step.detail}</p>
                      {step.key === 'limits' && downgradePreview.limits.blockers.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 text-destructive">
                          {downgradePreview.limits.blockers.map((b) => (
                            <li key={b.resource}>
                              {b.label}: {b.unit === 'bytes' ? formatBytes(b.current) : Number(b.current).toLocaleString('en-US')} of{' '}
                              {b.unit === 'bytes' ? formatBytes(b.limit) : Number(b.limit).toLocaleString('en-US')}. {b.hint}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              {downgradePreview.limits.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-300">
                  <p className="font-medium">This month is already above the Free limits (this does not block the move):</p>
                  <ul className="mt-1 list-disc pl-5">
                    {downgradePreview.limits.warnings.map((w) => (
                      <li key={w.resource}>
                        {w.label}: {w.unit === 'bytes' ? formatBytes(w.current) : Number(w.current).toLocaleString('en-US')} of{' '}
                        {w.unit === 'bytes' ? formatBytes(w.limit) : Number(w.limit).toLocaleString('en-US')}. {w.hint}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {downgradePreview.outstanding.droppedUpgrade > 0 && (
                <p className="text-xs text-muted-foreground">
                  The upgrade whose payment failed is cancelled and not charged.
                </p>
              )}
              {downgradePreview.alreadyScheduled && (
                <p className="text-xs text-muted-foreground">Your move to Free is already scheduled.</p>
              )}
              <div className="flex justify-end gap-2">
                {downgradePreview.steps[0]?.status === 'blocked' && (
                  <Button variant="outline" onClick={() => { setShowDowngradeDialog(false); setShowCardDialog(true); }}>
                    Add a card
                  </Button>
                )}
                <Button variant="outline" onClick={() => setShowDowngradeDialog(false)}>Keep my plan</Button>
                <Button onClick={handleConfirmDowngrade} disabled={!downgradePreview.canProceed || downgrading || !canManage}>
                  {downgrading
                    ? 'Working…'
                    : downgradePreview.outstanding.total > 0
                      ? `Pay ${formatMoney(downgradePreview.outstanding.total, downgradePreview.currency)} and move to Free`
                      : 'Move to Free'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
