import { createHash, randomInt, randomUUID } from 'crypto';
import { isBeta, RELEASE_LABEL } from '../../common/utils/release-stage';
import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { activeTeamOf } from '../teams/active-team';
import { PrismaService } from '../../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';
import { hasDashboardLanguages, hostedPageLocale, localeParam } from '../stripe/stripe-locale';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { RedisService } from '../redis/redis.service';
import { EmailService } from '../email/email.service';
import { QuickbooksService } from '../quickbooks/quickbooks.service';
import { scheduledFreeKey, scheduledPlanKey } from './scheduled-change';
import { PayPalService } from './paypal.service';
import { PAYFYIO_BLOCKING_STATUSES, PayfyioService, PayfyioWebhookEvent } from './payfyio.service';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { ACADEMIC_DOMAINS } from './academic-domains';
import { DEFAULT_PLANS, ENTERPRISE_CONTACT_EMAIL, ENTERPRISE_PLAN } from './default-plans';
import { UsageService } from './usage.service';
import { ChargeNotCompleted, chargeOutcome, outcomeOfStatus } from './charge-outcome';
import {
  LimitFinding,
  UNPAID_INVOICE_STATUSES,
  UsageSnapshot,
  invoiceOutstanding,
  isCardExempt,
  isEnterprisePlan,
  planLimitFindings,
  planRequiresCard,
  planMustKeepCard,
} from './billing-plan-rules';
import { grantedByRole, requireRolePermission } from '../teams/role-permissions';
import type { TeamMemberRole } from '@prisma/client';
import PDFDocument = require('pdfkit');
import { limitsForPlan } from '../edge-functions/function-limits';
import { EMBEDDING_PLAN_NAMES } from '../entitlement/entitlement.service';
import { PLAN_SLOT_WHERE } from '../../common/project-hold';
import {
  RENEWAL_CATCH_UP_DAYS,
  alreadyChargedForDue,
  billingCycleKey,
  billingDaysDueOn,
  nextBillingDateAfter,
  renewalDueDate,
} from './billing-cycle';
import { coded } from '../../common/errors/coded';

/**
 * The subscription as a member may read it. The joined `team` row never leaves the server (it
 * holds the organization's integration tokens); the payment processor's customer and subscription
 * ids are kept for the OWNER and ADMIN roles only; other roles get `'redacted'` where an id exists
 * (the dashboard only tests them for presence), null where none does.
 */
export function redactSubscriptionForRole<T extends Record<string, any>>(sub: T, role: TeamMemberRole): Omit<T, 'team'> {
  const { team: _team, ...rest } = sub;
  if (role === 'OWNER' || role === 'ADMIN') return rest;
  const out: Record<string, any> = { ...rest };
  for (const key of ['stripeCustomerId', 'stripeSubscriptionId']) {
    if (key in out) out[key] = out[key] ? 'redacted' : null;
  }
  return out as Omit<T, 'team'>;
}

/** Remembers a renewal the processor charged, so a lost DB write can never lead to a second charge. */
const CHARGED_MARKER_TTL_SECONDS = 45 * 24 * 60 * 60;
/** How long the portal waits for the customer's saved language before it opens without one. */
const LOCALE_LOOKUP_TIMEOUT_MS = 1000;
/** One customer mail per failure event. */
const BILLING_MAIL_TTL_SECONDS = 45 * 24 * 60 * 60;
/**
 * One plan change, move to Free or payment retry per team at a time. Longer than a
 * charge can take (the processor client times out at 80 s); if it ever lapses, the
 * charge idempotency keys below still stop a second charge.
 */
const BILLING_CHANGE_LOCK_TTL_SECONDS = 120;
/** The attempt counter behind a user-started charge's idempotency key; outlives the processor's 24 h key memory. */
const CHARGE_ATTEMPT_TTL_SECONDS = 2 * 24 * 60 * 60;

/**
 * The processor answered, so the outcome of this attempt is known and a new
 * attempt may charge (a decline, a card that needs 3-D Secure, a rejected request).
 * No answer (timeout, connection reset) is unknown: the next attempt reuses the
 * same key, so a charge that did go through is returned instead of made again.
 */
export function chargeOutcomeKnown(err: any): boolean {
  const status = Number(err?.statusCode ?? err?.raw?.statusCode);
  return Number.isFinite(status) && status >= 400;
}

/** Same charge request, same digest: the processor rejects a reused key with other parameters. */
export function chargeRequestDigest(opts: {
  amount: number;
  currency: string;
  customerId: string;
  paymentMethodId: string;
  metadata?: Record<string, string>;
}): string {
  const meta = Object.keys(opts.metadata ?? {})
    .sort()
    .map((k) => [k, opts.metadata![k]]);
  return createHash('sha256')
    .update(JSON.stringify([opts.amount, opts.currency, opts.customerId, opts.paymentMethodId, meta]))
    .digest('hex')
    .slice(0, 24);
}

/** The processor asked the cardholder to confirm the payment (3-D Secure, SCA). */
function needsCardholderAction(err: any, paymentIntentStatus?: string): boolean {
  if (paymentIntentStatus === 'requires_action') return true;
  const codes = [err?.code, err?.decline_code, err?.raw?.code, err?.raw?.decline_code];
  return codes.includes('authentication_required');
}

/** Set once the Enterprise plan has been created, so it is never re-created after a deliberate delete. */
const ENTERPRISE_SEEDED_KEY = 'plans.enterprise_seeded';

/** Worldwide university/college domains, built once for O(1) lookup. */
const ACADEMIC_DOMAIN_SET = new Set(ACADEMIC_DOMAINS);

/** A subscription's current period: top-level on older API versions, on the first item since 2025-03-31. */
function subscriptionPeriod(stripeSub: any): { start: number | null; end: number | null } {
  const item = stripeSub?.items?.data?.[0];
  const start = stripeSub?.current_period_start ?? item?.current_period_start ?? null;
  const end = stripeSub?.current_period_end ?? item?.current_period_end ?? null;
  return { start: typeof start === 'number' ? start : null, end: typeof end === 'number' ? end : null };
}


/** Wrong guesses allowed per emailed student verification code before it is void. */
export const STUDENT_OTP_MAX_ATTEMPTS = 5;

@Injectable()
export class BillingService implements OnModuleInit {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly realtime: RealtimeEventsService,
    private readonly redis: RedisService,
    private readonly email: EmailService,
    private readonly quickbooks: QuickbooksService,
    private readonly paypal: PayPalService,
    private readonly usage?: UsageService,
    private readonly payfyio?: PayfyioService,
    private readonly alerts?: PlatformAlertsService,
  ) {}

  /** Fire-and-forget: push a paid sale to QuickBooks as a Sales Receipt. */
  private recordQbSale(invoiceId: string | undefined) {
    if (!invoiceId) return;
    void this.quickbooks.recordSale(invoiceId).catch(() => {});
  }

  async onModuleInit() {
    await this.ensureDefaultPlans();
    await this.ensureEnterprisePlan();
    if (this.stripe.isEnabled()) {
      try {
        await this.syncStripePlans();
      } catch (err: any) {
        this.logger.error(`Failed to sync Stripe plans: ${err.message}`);
      }
    }
  }

  /**
   * A new installation starts with an empty plans table, and without the free
   * plan no organization gets a subscription and nobody can create a project.
   * Write the default plans then — only when there is no plan at all, so an
   * installation whose plans exist (edited or not) is never touched.
   */
  private async ensureDefaultPlans(): Promise<void> {
    try {
      if ((await this.prisma.plan.count()) > 0) return;
      const { count } = await this.prisma.plan.createMany({
        data: DEFAULT_PLANS,
        skipDuplicates: true,
      });
      this.logger.log(`The plans table was empty; created ${count} default plans`);
    } catch (err: any) {
      this.logger.error(`Could not create the default plans: ${err?.message ?? err}`);
    }
  }

  /**
   * Enterprise is added to installations that predate it: created once, only
   * when no plan of that name exists, and never again after that (a marker in
   * system_settings), so a root who deletes or renames it is not overruled at
   * the next boot. An existing row is only looked up by name, never written.
   */
  private async ensureEnterprisePlan(): Promise<void> {
    try {
      const existing = await this.prisma.plan.findUnique({ where: { name: 'enterprise' }, select: { id: true } });
      if (existing) return;
      const marker = await this.prisma.systemSetting.findUnique({ where: { key: ENTERPRISE_SEEDED_KEY } });
      if (marker) return;
      const { count } = await this.prisma.plan.createMany({ data: [ENTERPRISE_PLAN], skipDuplicates: true });
      await this.prisma.systemSetting.upsert({
        where: { key: ENTERPRISE_SEEDED_KEY },
        create: { key: ENTERPRISE_SEEDED_KEY, value: { at: new Date().toISOString() } },
        update: {},
      });
      if (count > 0) this.logger.log('Created the Enterprise plan');
    } catch (err: any) {
      this.logger.error(`Could not create the Enterprise plan: ${err?.message ?? err}`);
    }
  }

  /**
   * The public Enterprise plan with a price is bought like any other. An Enterprise row that is
   * hidden or has no price is one organization's own terms: no checkout, no self-serve change to it.
   */
  private assertSelfServePlan(plan: { name: string; features?: unknown; isPublic?: boolean; priceMonthly?: number }): void {
    if (isEnterprisePlan(plan) && !(plan.isPublic === true && (plan.priceMonthly ?? 0) > 0)) {
      throw new BadRequestException(
        coded('ENTERPRISE_PLAN_BY_CONTACT', `This Enterprise plan is arranged with our team and cannot be bought here. Write to ${ENTERPRISE_CONTACT_EMAIL} and we will set it up for your organization.`, { email: ENTERPRISE_CONTACT_EMAIL }),
      );
    }
  }

  /**
   * Sync paid plans with Stripe: create products + prices if missing.
   * Replaces the need for STRIPE_PRO_PRICE_ID / STRIPE_BUSINESS_PRICE_ID env vars.
   */
  async syncStripePlans(): Promise<void> {
    const paidPlans = await this.prisma.plan.findMany({
      where: { priceMonthly: { gt: 0 } },
    });

    for (const plan of paidPlans) {
      try {
        await this.ensureStripePlanArtifacts(plan);
      } catch (err: any) {
        this.logger.error(`Failed to sync plan ${plan.name} with Stripe: ${err.message}`);
      }
    }
  }

  private async ensureStripePlanArtifacts<T extends {
    id: string;
    name: string;
    displayName: string;
    maxProjects: number | null;
    dedicatedDb: boolean;
    priceMonthly: number;
    stripeProductId: string | null;
    stripePriceId: string | null;
  }>(plan: T): Promise<T & { stripeProductId: string; stripePriceId: string }> {
    let next = { ...plan };

    if (!next.stripeProductId) {
      const product = await this.stripe.createProduct(
        `basefyio ${next.displayName}`,
        `${next.displayName} plan — ${next.maxProjects || 'unlimited'} projects, ${next.dedicatedDb ? 'dedicated' : 'shared'} database`,
      );
      next = {
        ...next,
        stripeProductId: product.id,
      };
      await this.prisma.plan.update({
        where: { id: next.id },
        data: { stripeProductId: product.id },
      });
      this.logger.log(`Stripe product created for ${next.name}: ${product.id}`);
    }

    if (!next.stripePriceId) {
      const price = await this.stripe.createPrice({
        productId: next.stripeProductId!,
        unitAmount: next.priceMonthly,
        currency: 'usd',
        interval: 'month',
      });
      next = {
        ...next,
        stripePriceId: price.id,
      };
      await this.prisma.plan.update({
        where: { id: next.id },
        data: { stripePriceId: price.id },
      });
      this.logger.log(
        `Stripe price created for ${next.name}: ${price.id} ($${(next.priceMonthly / 100).toFixed(2)}/mo)`,
      );
    }

    return next as T & { stripeProductId: string; stripePriceId: string };
  }

  /** List all publicly available plans */
  async listPlans() {
    const plans = await this.prisma.plan.findMany({
      where: { isPublic: true },
      orderBy: { priceMonthly: 'asc' },
    });
    // The pricing page states what the server enforces: the same code tables, never copies of them.
    return plans.map((p) => {
      const f = limitsForPlan(p.name, p.features as Record<string, unknown> | null);
      return {
        ...p,
        functionLimits: {
          functionsPerProject: f.functions,
          callsPerMonth: f.invocationsMonth,
          wallClockSeconds: Math.round(f.wallClockMs / 1000),
          memoryMb: f.memoryMb,
          concurrency: f.concurrency,
          scheduleMinMinutes: f.scheduleMinMinutes,
        },
        embeddingsWithPlatformKey: EMBEDDING_PLAN_NAMES.includes(String(p.name).toLowerCase()),
      };
    });
  }

  /** Get all plans including non-public (for internal use) */
  async getAllPlans() {
    return this.prisma.plan.findMany({
      orderBy: { priceMonthly: 'asc' },
    });
  }

  /** Get a plan by name */
  async getPlanByName(name: string) {
    const plan = await this.prisma.plan.findUnique({ where: { name } });
    if (!plan) throw new NotFoundException(coded('PLAN_NOT_FOUND', `Plan "${name}" not found`, { plan: name }));
    return plan;
  }

  /** Get team's current subscription with plan details. Auto-creates Free if missing. */
  async getTeamSubscription(teamId: string) {
    let sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true, team: true },
    });

    if (!sub) {
      this.logger.warn(`No subscription for team ${teamId} — auto-creating Free subscription`);
      try {
        await this.createFreeSubscription(teamId);
        sub = await this.prisma.subscription.findUnique({
          where: { teamId },
          include: { plan: true, team: true },
        });
      } catch (err: any) {
        this.logger.error(`Failed to auto-create Free subscription for team ${teamId}: ${err.message}`);
        return null;
      }
    }

    // Check if team has payment method
    let hasPaymentMethod = false;
    if (sub?.stripeCustomerId && this.stripe.isEnabled()) {
      try {
        const pm = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId);
        hasPaymentMethod = !!pm;
      } catch {
        hasPaymentMethod = false;
      }
    }

    const scheduledPlanChange = sub ? await this.getScheduledPlanChange(teamId).catch(() => null) : null;
    return {
      ...sub,
      hasPaymentMethod,
      accountStatus: sub?.team?.accountStatus || 'ACTIVE',
      scheduledPlanChange,
    };
  }

  /** Create a Free plan subscription for a new team + Stripe customer */
  async createFreeSubscription(teamId: string, ownerEmail?: string, teamName?: string) {
    const freePlan = await this.prisma.plan.findUnique({ where: { name: 'free' } });
    if (!freePlan) {
      this.logger.error('Free plan not found in database. Run prisma db seed.');
      throw new Error('Free plan not found');
    }

    let stripeCustomerId: string | null = null;
    if (this.stripe.isEnabled() && ownerEmail) {
      try {
        const team = teamName || (await this.prisma.team.findUnique({ where: { id: teamId }, select: { name: true } }))?.name || 'Unknown';
        const customer = await this.stripe.getOrCreateCustomer({
          teamId,
          teamName: team,
          email: ownerEmail,
        });
        stripeCustomerId = customer.id;
        this.logger.log(`Stripe customer created for team ${teamId}: ${stripeCustomerId}`);
      } catch (err: any) {
        this.logger.warn(`Failed to create Stripe customer for team ${teamId}: ${err.message}`);
      }
    }

    // Another request of the team may have made the row meanwhile: it stays as it is (atomic upsert),
    // and only a missing Stripe customer is filled in.
    let subscription = await this.prisma.subscription.upsert({
      where: { teamId },
      update: {},
      create: { teamId, planId: freePlan.id, status: 'ACTIVE', stripeCustomerId },
    });
    if (stripeCustomerId && !subscription.stripeCustomerId) {
      await this.prisma.subscription.updateMany({ where: { teamId, stripeCustomerId: null }, data: { stripeCustomerId } });
      subscription = await this.prisma.subscription.findUniqueOrThrow({ where: { teamId } });
    }

    await this.prisma.teamUsage.upsert({
      where: { teamId },
      update: {},
      create: {
        teamId,
        projectCount: 0,
        storageBytes: BigInt(0),
        memberCount: 1,
        dbSizeBytes: BigInt(0),
        apiRequestsMonth: 0,
        bandwidthMonth: BigInt(0),
        mauCount: 0,
      },
    });

    this.logger.log(`Free subscription created for team ${teamId}`);
    return subscription;
  }

  /** Create a Stripe Checkout session for upgrading */
  async createCheckoutSession(
    teamId: string,
    userId: string,
    planName: string,
    successUrl: string,
    cancelUrl: string,
  ) {
    await this.assertTeamOwner(teamId, userId);

    let plan = await this.getPlanByName(planName);
    this.assertSelfServePlan(plan);
    if (!plan.stripePriceId) {
      if (!this.stripe.isEnabled() || plan.priceMonthly <= 0) {
        throw new BadRequestException(coded('PLAN_NOT_PAID', `Plan "${planName}" is not a paid plan`, { plan: planName }));
      }
      plan = await this.ensureStripePlanArtifacts(plan);
    }
    const checkoutPriceId = plan.stripePriceId;
    if (!checkoutPriceId) {
      throw new BadRequestException(coded('PLAN_WITHOUT_PRICE', `Plan "${planName}" has no Stripe price`, { plan: planName }));
    }

    const sub = await this.getTeamSubscription(teamId);
    // A second paid subscription on top of one that is billed already would
    // charge the customer twice: a running processor subscription, or a
    // prepaid paid plan renewed by our own job. Those change plan in Billing.
    const localPaid = !!sub && (sub as any).plan?.priceMonthly > 0 && sub.status !== 'CANCELED';
    if (sub?.stripeSubscriptionId || localPaid) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'already_subscribed',
        message: 'This organization already has a paid plan. Change the plan from Billing instead.',
      });
    }
    const team = await this.prisma.team.findUnique({ where: { id: teamId } });
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!team || !user) throw new NotFoundException(coded('BILLING_ACCOUNT_NOT_FOUND', 'Team or user not found'));

    const customer = await this.stripe.getOrCreateCustomer({
      teamId,
      teamName: team.name,
      email: user.email,
      existingCustomerId: sub?.stripeCustomerId,
    });

    // Also covers a stored id Stripe no longer knows (test-mode leftover): getOrCreateCustomer replaced it.
    if (sub && sub.stripeCustomerId !== customer.id) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { stripeCustomerId: customer.id },
      });
    }

    // A paid plan is never chosen without a saved default card (owner, 2026-11-20).
    if (planRequiresCard(plan) && !(await this.stripe.getDefaultPaymentMethod(customer.id))) {
      throw this.cardRequired(plan);
    }

    const session = await this.stripe.createCheckoutSession({
      customerId: customer.id,
      priceId: checkoutPriceId,
      teamId,
      successUrl,
      cancelUrl,
      ...localeParam(hostedPageLocale(user.locale)),
    });

    return { url: session.url, sessionId: session.id };
  }

  /** Create a Stripe Customer Portal session */
  async createPortalSession(teamId: string, userId: string, returnUrl: string) {
    await this.assertTeamOwner(teamId, userId);

    const sub = await this.getTeamSubscription(teamId);
    if (!sub?.stripeCustomerId) {
      throw new BadRequestException(coded('STRIPE_SUBSCRIPTION_NOT_FOUND', 'No active Stripe subscription found'));
    }

    const session = await this.stripe.createPortalSession({
      customerId: sub.stripeCustomerId,
      returnUrl,
      ...localeParam(await this.portalLocale(userId)),
    });

    return { url: session.url };
  }

  /** The portal's language, from the acting user's account. A failed or slow lookup must not block the portal. */
  private async portalLocale(userId: string): Promise<string | undefined> {
    if (!hasDashboardLanguages()) return undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), LOCALE_LOOKUP_TIMEOUT_MS);
      });
      const lookup = this.prisma.user.findUnique({ where: { id: userId }, select: { locale: true } });
      return hostedPageLocale((await Promise.race([lookup, timeout]))?.locale);
    } catch {
      // The error text is left out: a database error can quote the query's values.
      this.logger.warn('Could not read the saved language for the billing portal, continuing without it');
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Student / education discount ───────────────────────────────────────────

  /** Apply a team's student discount to a base amount in cents. */
  private withStudentDiscount(amountCents: number, discountPercent?: number | null): number {
    const pct = Math.min(Math.max(discountPercent ?? 0, 0), 100);
    if (!pct) return amountCents;
    return Math.round((amountCents * (100 - pct)) / 100);
  }

  /**
   * Is this an academic (student/teacher) email? Two layers of coverage:
   *  1) Suffix rules — catch ANY institution under the common academic patterns
   *     used worldwide: .edu, .edu.<cc>, .ac.<cc>, .sch.<cc>, and US K-12
   *     (.k12.<state>.us). Works even for institutions not in the dataset.
   *  2) A bundled dataset of 10k+ real university/college domains — catches
   *     institutions on generic TLDs (e.g. Canada .ca, Germany .de, France .fr)
   *     that the suffix rules can't express. Subdomains (mail.uni.de,
   *     student.x.ac.uk) match via their registrable parent.
   */
  private isAcademicEmail(email: string): boolean {
    const domain = (email || '').trim().toLowerCase().split('@')[1] || '';
    if (!domain) return false;

    // Layer 1: academic suffix patterns.
    if (
      /(?:\.edu|\.edu\.[a-z]{2,3}|\.ac\.[a-z]{2,3}|\.sch\.[a-z]{2,3})$/.test(domain) ||
      domain.includes('.k12.')
    ) {
      return true;
    }

    // Layer 2: known university domain (exact or any parent suffix).
    const parts = domain.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
      if (ACADEMIC_DOMAIN_SET.has(parts.slice(i).join('.'))) return true;
    }
    return false;
  }

  /**
   * Verify student/teacher status for the education discount.
   * Uses SheerID when SHEERID_API_KEY + SHEERID_PROGRAM_ID are configured;
   * otherwise falls back to academic-email-domain verification.
   */
  private async checkStudentEligibility(email: string): Promise<boolean> {
    const sheerKey = process.env.SHEERID_API_KEY;
    const sheerProgram = process.env.SHEERID_PROGRAM_ID;
    if (sheerKey && sheerProgram) {
      try {
        const res = await fetch(
          `https://services.sheerid.com/rest/v2/verification/program/${sheerProgram}/step/collectStudentPersonalInfo`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${sheerKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ email }),
            signal: AbortSignal.timeout(15_000),
          },
        );
        const data: any = await res.json().catch(() => ({}));
        if (data?.currentStep === 'success' || data?.verificationStatus === 'success') {
          return true;
        }
        // SheerID inconclusive → fall through to domain heuristic.
      } catch (err: any) {
        this.logger.warn(`SheerID verification failed, falling back to domain check: ${err.message}`);
      }
    }
    return this.isAcademicEmail(email);
  }

  private studentOtpKey(teamId: string, email: string): string {
    return `student_otp:${teamId}:${email.trim().toLowerCase()}`;
  }

  /**
   * Step 1 — the email must be an academic address AND the person must prove they
   * own it: we email a one-time code. Domain alone isn't enough (anyone could
   * type name@harvard.edu), so the OTP is what actually grants the discount.
   */
  async requestStudentOtp(teamId: string, userId: string, email: string) {
    await this.assertTeamOwner(teamId, userId);
    const clean = (email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) {
      throw new BadRequestException(coded('STUDENT_EMAIL_INVALID', 'Please enter a valid email address'));
    }

    const eligible = await this.checkStudentEligibility(clean);
    if (!eligible) {
      return {
        otpSent: false,
        messageCode: 'NOT_ACADEMIC',
        message:
          'This does not look like a recognized academic email. Use your school/university address (e.g. name@university.edu).',
      };
    }

    // Rate-limit: one code per 60s per (team,email).
    const rateKey = `${this.studentOtpKey(teamId, clean)}:rate`;
    if (await this.redis.get(rateKey)) {
      throw new BadRequestException(coded('STUDENT_CODE_TOO_SOON', 'Please wait a moment before requesting a new code.'));
    }

    // Math.random is not a cryptographic generator: its output is predictable
    // from previous values, and this code is a verification credential sent by
    // email. auth.service.ts already uses randomInt for exactly this, so the
    // difference here was an oversight rather than a decision.
    const otp = String(randomInt(100000, 1000000));
    await this.redis.set(this.studentOtpKey(teamId, clean), otp, 600); // 10 min
    // A new code starts a fresh attempt budget.
    await this.redis.del(`${this.studentOtpKey(teamId, clean)}:fails`);
    await this.redis.set(rateKey, '1', 60);
    await this.email.sendStudentVerifyEmail(clean, otp, { userId }).catch((err) => {
      this.logger.error(`Failed to send student OTP to ${clean}: ${err.message}`);
    });

    this.logger.log(`Student verification code sent to ${clean} (team ${teamId})`);
    return { otpSent: true, messageCode: 'CODE_SENT', message: `We sent a 6-digit code to ${clean}.` };
  }

  /**
   * Step 2 — confirm the emailed code. Only on a correct code do we apply the
   * 90% discount, which proves the person controls the academic mailbox.
   */
  async confirmStudentOtp(teamId: string, userId: string, email: string, code: string) {
    await this.assertTeamOwner(teamId, userId);
    const clean = (email || '').trim().toLowerCase();
    const key = this.studentOtpKey(teamId, clean);
    const stored = await this.redis.get(key);
    if (!stored) {
      return { verified: false, discountPercent: 0, messageCode: 'CODE_EXPIRED', message: 'Code expired. Please request a new one.' };
    }
    if (stored !== (code || '').trim()) {
      // A code allows a few wrong guesses only; after that it is void and a new one must be requested.
      const failsKey = `${key}:fails`;
      const fails = await this.redis.hit(failsKey, 600);
      if (fails >= STUDENT_OTP_MAX_ATTEMPTS) {
        await this.redis.del(key);
        await this.redis.del(failsKey);
        return { verified: false, discountPercent: 0, messageCode: 'TOO_MANY_CODES', message: 'Too many wrong codes. Please request a new one.' };
      }
      return { verified: false, discountPercent: 0, messageCode: 'CODE_WRONG', message: 'Invalid code. Please try again.' };
    }

    await this.redis.del(key);
    await this.redis.del(`${key}:fails`);
    const DISCOUNT = 90;
    await this.prisma.subscription.update({
      where: { teamId },
      data: {
        studentDiscountPercent: DISCOUNT,
        studentVerifiedEmail: clean,
        studentVerifiedAt: new Date(),
      },
    });
    this.logger.log(`Student discount (${DISCOUNT}%) applied to team ${teamId} via verified ${clean}`);

    return {
      verified: true,
      discountPercent: DISCOUNT,
      messageCode: 'VERIFIED',
      message: `Verified! ${DISCOUNT}% education discount applied to your subscription.`,
    };
  }

  /**
   * Generate a professional Invoice or Receipt PDF (Stripe-independent), styled
   * after a standard billing document: header, seller/bill-to, line items, totals.
   */
  async generateInvoicePdf(
    teamId: string,
    userId: string,
    invoiceId: string,
    kind: 'invoice' | 'receipt' = 'invoice',
  ): Promise<Buffer> {
    await this.assertCanViewBilling(teamId, userId);
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, teamId },
      include: { team: true, lineItems: true },
    });
    if (!invoice) throw new NotFoundException(coded('INVOICE_NOT_FOUND', 'Invoice not found'));

    const account = await this.prisma.billingAccount.findUnique({ where: { teamId } });
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });

    const isReceipt = kind === 'receipt';
    let pm: { brand?: string; last4?: string } | null = null;
    if (isReceipt && this.stripe.isEnabled() && sub?.stripeCustomerId) {
      const m = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId).catch(() => null);
      if (m?.card) pm = { brand: m.card.brand, last4: m.card.last4 };
    }

    const cur = invoice.currency.toUpperCase();
    const money = (c: number) => `$${(c / 100).toFixed(2)}`;
    const dt = (d: Date | null) =>
      d ? new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '—';
    const outstanding = Math.max(invoice.amountDue - invoice.amountPaid, 0);

    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

    const DARK = '#0f172a', GREY = '#475569', MUTE = '#94a3b8', LINE = '#e2e8f0';

    // Header — title left, brand right
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(28).text(isReceipt ? 'Receipt' : 'Invoice', 50, 50);
    doc.fillColor('#3b82f6').fontSize(18).text('basefyio', 350, 56, { width: 195, align: 'right' });
    if (isBeta()) {
      // The same small "beta" that sits next to the mark everywhere else.
      doc.fillColor(MUTE).font('Helvetica').fontSize(8).text(RELEASE_LABEL, 350, 78, { width: 195, align: 'right' });
    }

    // Meta block
    let y = 100;
    doc.fontSize(9);
    const meta = (label: string, val: string) => {
      doc.font('Helvetica-Bold').fillColor(DARK).text(label, 50, y, { width: 95 });
      doc.font('Helvetica').fillColor(GREY).text(val, 150, y, { width: 250 });
      y += 15;
    };
    meta(isReceipt ? 'Receipt number' : 'Invoice number', invoice.stripeInvoiceId || invoice.id.slice(0, 18));
    meta('Date of issue', dt(invoice.createdAt));
    if (isReceipt) {
      meta('Payment date', dt(invoice.createdAt));
      if (pm) meta('Payment method', `${(pm.brand || 'CARD').toUpperCase()} •••• ${pm.last4 || '••••'}`);
    } else {
      meta('Date due', dt(invoice.periodStart || invoice.createdAt));
    }

    // Seller / Bill to
    y += 12;
    const colTop = y;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text('basefyio (Talya Smart)', 50, y);
    doc.font('Helvetica').fillColor(GREY)
      .text('support@basefyio.com', 50, y + 14)
      .text('basefyio.com', 50, y + 28);

    let by = colTop;
    doc.font('Helvetica-Bold').fillColor(DARK).text('Bill to', 320, by);
    by += 14;
    doc.font('Helvetica').fillColor(GREY);
    const bl = (t?: string | null) => { if (t && t.trim()) { doc.text(t, 320, by, { width: 225 }); by += 14; } };
    bl(account?.companyName || invoice.team?.name);
    bl(account?.addressLine1);
    bl(account?.addressLine2);
    bl([account?.city, account?.state, account?.postalCode].filter(Boolean).join(', '));
    bl(account?.country);
    bl(account?.billingEmail);

    // Big amount line
    y = Math.max(colTop + 42, by) + 26;
    doc.font('Helvetica-Bold').fontSize(15).fillColor(DARK);
    if (isReceipt) {
      doc.text(`${money(invoice.amountPaid)} ${cur} paid on ${dt(invoice.createdAt)}`, 50, y);
    } else {
      doc.text(`${money(invoice.amountDue)} ${cur}${outstanding > 0 ? ` due ${dt(invoice.periodStart || invoice.createdAt)}` : ''}`, 50, y);
    }
    y += 34;

    // Line items table
    const C = { desc: 50, qty: 330, unit: 390, amt: 480 };
    doc.font('Helvetica').fontSize(8).fillColor(MUTE);
    doc.text('Description', C.desc, y);
    doc.text('Qty', C.qty, y);
    doc.text('Unit price', C.unit, y);
    doc.text('Amount', C.amt, y, { width: 65, align: 'right' });
    y += 12;
    doc.moveTo(50, y).lineTo(545, y).strokeColor(LINE).stroke();
    y += 10;

    const items = invoice.lineItems?.length
      ? invoice.lineItems.map((li) => ({
          desc: li.description,
          period: '',
          qty: li.quantity,
          unit: li.unitPriceCents,
          amt: li.amountCents,
        }))
      : [{
          desc: `basefyio ${sub?.plan?.displayName || 'subscription'}`,
          period: invoice.periodStart && invoice.periodEnd ? `${dt(invoice.periodStart)} – ${dt(invoice.periodEnd)}` : '',
          qty: 1,
          unit: invoice.amountDue,
          amt: invoice.amountDue,
        }];

    for (const it of items) {
      doc.font('Helvetica').fontSize(9).fillColor(DARK);
      doc.text(it.desc, C.desc, y, { width: 270 });
      doc.text(String(it.qty), C.qty, y);
      doc.text(money(it.unit), C.unit, y);
      doc.text(money(it.amt), C.amt, y, { width: 65, align: 'right' });
      y += 13;
      if (it.period) {
        doc.fontSize(8).fillColor(MUTE).text(it.period, C.desc, y, { width: 270 });
        y += 13;
      }
      y += 4;
    }

    // Totals
    y += 6;
    doc.moveTo(330, y).lineTo(545, y).strokeColor(LINE).stroke();
    y += 10;
    const tot = (label: string, val: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(DARK);
      doc.text(label, 330, y);
      doc.text(val, 430, y, { width: 115, align: 'right' });
      y += 16;
    };
    tot('Subtotal', money(invoice.amountDue));
    tot('Total', money(invoice.amountDue));
    if (isReceipt) tot('Amount paid', `${money(invoice.amountPaid)} ${cur}`, true);
    else tot('Amount due', `${money(outstanding)} ${cur}`, true);

    // Footer
    doc.font('Helvetica').fontSize(8).fillColor(MUTE)
      .text('basefyio by Talya Smart · support@basefyio.com · basefyio.com', 50, 770, { width: 495, align: 'center' });

    doc.end();
    return done;
  }

  /** Get invoices for a team */
  async getInvoices(teamId: string, userId: string) {
    await this.assertCanViewBilling(teamId, userId);

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });

    if (this.stripe.isEnabled() && sub?.stripeCustomerId) {
      try {
        const stripeInvoices = await this.stripe.listInvoices(sub.stripeCustomerId, 50);
        for (const inv of stripeInvoices) {
          await this.prisma.invoice.upsert({
            where: { stripeInvoiceId: inv.id },
            update: {
              amountDue: inv.amount_due || 0,
              amountPaid: inv.amount_paid || 0,
              currency: inv.currency || 'usd',
              status: inv.status || 'open',
              invoiceUrl: inv.hosted_invoice_url || null,
              invoicePdf: inv.invoice_pdf || null,
              periodStart: inv.period_start ? new Date(inv.period_start * 1000) : null,
              periodEnd: inv.period_end ? new Date(inv.period_end * 1000) : null,
            },
            create: {
              teamId,
              stripeInvoiceId: inv.id,
              amountDue: inv.amount_due || 0,
              amountPaid: inv.amount_paid || 0,
              currency: inv.currency || 'usd',
              status: inv.status || 'open',
              invoiceUrl: inv.hosted_invoice_url || null,
              invoicePdf: inv.invoice_pdf || null,
              periodStart: inv.period_start ? new Date(inv.period_start * 1000) : null,
              periodEnd: inv.period_end ? new Date(inv.period_end * 1000) : null,
            },
          });
        }
      } catch (err: any) {
        this.logger.warn(`Stripe invoice sync failed for team ${teamId}: ${err.message}`);
      }
    }

    return this.prisma.invoice.findMany({
      where: { teamId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /** Handle Stripe webhook: checkout.session.completed */
  async handleCheckoutCompleted(session: any) {
    const teamId = session.metadata?.teamId;
    if (!teamId) {
      this.logger.warn('Checkout completed without teamId metadata');
      return;
    }

    const subscriptionId = session.subscription;
    const customerId = session.customer;

    if (!subscriptionId) return;

    const stripeSub = await this.stripe.getSubscription(subscriptionId);
    const priceId = stripeSub.items.data[0]?.price?.id;

    if (!priceId) {
      this.logger.warn(`No price ID found for subscription ${subscriptionId}`);
      return;
    }

    const plan = await this.prisma.plan.findFirst({
      where: { stripePriceId: priceId },
    });

    if (!plan) {
      this.logger.warn(`No plan found for Stripe price ${priceId}`);
      return;
    }

    await this.prisma.subscription.upsert({
      where: { teamId },
      update: {
        planId: plan.id,
        status: 'ACTIVE',
        stripeCustomerId: customerId,
        stripeSubscriptionId: subscriptionId,
        currentPeriodStart: new Date((subscriptionPeriod(stripeSub).start ?? 0) * 1000),
        currentPeriodEnd: new Date((subscriptionPeriod(stripeSub).end ?? 0) * 1000),
        cancelAtPeriodEnd: stripeSub.cancel_at_period_end,
        // The processor bills this plan from now on: our own renewal job must
        // not charge it too, and an old failure must not freeze a paying team.
        billingDayOfMonth: null,
        nextBillingDate: null,
        pendingPlanId: null,
        pendingAmountDue: null,
        retryCount: 0,
        lastRetryDate: null,
        firstFailureAt: null,
      },
      create: {
        teamId,
        planId: plan.id,
        status: 'ACTIVE',
        stripeCustomerId: customerId,
        stripeSubscriptionId: subscriptionId,
        currentPeriodStart: new Date((subscriptionPeriod(stripeSub).start ?? 0) * 1000),
        currentPeriodEnd: new Date((subscriptionPeriod(stripeSub).end ?? 0) * 1000),
      },
    });
    await this.prisma.team.updateMany({ where: { id: teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });

    this.logger.log(`Team ${teamId} upgraded to ${plan.name} via checkout`);
  }

  /**
   * The processor's subscription status in our terms. A status that is not
   * paid for (unpaid, paused) or unknown is PAST_DUE, never ACTIVE: an unpaid
   * subscription must not read as a paying one.
   */
  static subscriptionStatusFor(status: unknown): 'ACTIVE' | 'PAST_DUE' | 'CANCELED' | 'TRIALING' | 'INCOMPLETE' {
    switch (status) {
      case 'active':
        return 'ACTIVE';
      case 'trialing':
        return 'TRIALING';
      case 'incomplete':
        return 'INCOMPLETE';
      case 'canceled':
      case 'incomplete_expired':
        return 'CANCELED';
      case 'past_due':
      case 'unpaid':
      case 'paused':
      default:
        return 'PAST_DUE';
    }
  }

  /**
   * Whether an event about processor subscription `subscriptionId` may change
   * this subscription row: the row is linked to that subscription, or to none
   * and the team is not on prepaid billing (an update can arrive before its
   * checkout). An event for a subscription the team has replaced is late.
   */
  private isTeamsProcessorSubscription(
    row: { stripeSubscriptionId: string | null; billingDayOfMonth: number | null } | null,
    subscriptionId: string | undefined,
  ): boolean {
    if (!row) return true;
    if (row.stripeSubscriptionId) return row.stripeSubscriptionId === subscriptionId;
    return row.billingDayOfMonth == null;
  }

  /** Handle Stripe webhook: customer.subscription.updated */
  async handleSubscriptionUpdated(eventSub: any) {
    const teamId = eventSub.metadata?.teamId;
    if (!teamId) return;

    const existing = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!this.isTeamsProcessorSubscription(existing, eventSub.id)) {
      this.logger.warn(
        `Subscription ${eventSub.id} updated for team ${teamId}, which is billed through ${existing?.stripeSubscriptionId ?? 'prepaid billing'} now; ignored`,
      );
      return;
    }

    // Deliveries are not ordered: apply the subscription as it is now, never a
    // possibly older snapshot from the event. A failed read fails the delivery
    // and it is retried.
    const stripeSub = eventSub.id ? await this.stripe.getSubscription(eventSub.id) : eventSub;
    const priceId = stripeSub.items?.data?.[0]?.price?.id;
    const plan = priceId
      ? await this.prisma.plan.findFirst({ where: { stripePriceId: priceId } })
      : null;

    const data: any = {
      status: BillingService.subscriptionStatusFor(stripeSub.status),
      cancelAtPeriodEnd: stripeSub.cancel_at_period_end ?? false,
      currentPeriodStart: subscriptionPeriod(stripeSub).start
        ? new Date((subscriptionPeriod(stripeSub).start as number) * 1000)
        : undefined,
      currentPeriodEnd: subscriptionPeriod(stripeSub).end
        ? new Date((subscriptionPeriod(stripeSub).end as number) * 1000)
        : undefined,
    };

    if (plan) data.planId = plan.id;

    const freePlan = await this.prisma.plan.findUnique({ where: { name: 'free' } });
    await this.prisma.subscription.upsert({
      where: { teamId },
      update: data,
      create: {
        teamId,
        planId: data.planId || freePlan?.id || '',
        status: data.status || 'ACTIVE',
        stripeCustomerId: stripeSub.customer || null,
        stripeSubscriptionId: stripeSub.id || null,
        currentPeriodStart: data.currentPeriodStart,
        currentPeriodEnd: data.currentPeriodEnd,
        cancelAtPeriodEnd: data.cancelAtPeriodEnd ?? false,
      },
    });

    this.logger.log(`Subscription updated for team ${teamId}: status=${stripeSub.status}`);
  }

  /** Handle Stripe webhook: customer.subscription.deleted */
  async handleSubscriptionDeleted(stripeSub: any) {
    const teamId = stripeSub.metadata?.teamId;
    if (!teamId) return;

    const freePlan = await this.prisma.plan.findUnique({ where: { name: 'free' } });
    if (!freePlan) return;

    const existing = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!existing) {
      this.logger.warn(`Subscription deleted for team ${teamId}, which has no subscription row; nothing to change`);
      return;
    }
    // A late deletion of a subscription the team has since replaced (a new
    // checkout, a move to prepaid billing) must not take the plan it pays for.
    // Without a stored id, only a team whose plan is the deleted
    // subscription's and is not on prepaid billing is moved.
    let matches = existing.stripeSubscriptionId === stripeSub.id;
    if (!existing.stripeSubscriptionId && existing.billingDayOfMonth == null) {
      const priceId = stripeSub.items?.data?.[0]?.price?.id;
      const plan = priceId ? await this.prisma.plan.findFirst({ where: { stripePriceId: priceId } }) : null;
      matches = !!plan && plan.id === existing.planId;
    }
    if (!stripeSub.id || !matches) {
      this.logger.warn(
        `Subscription ${stripeSub.id} deleted for team ${teamId}, which is billed through ${existing.stripeSubscriptionId ?? 'another plan'} now; ignored`,
      );
      return;
    }

    // updateMany: a team deleted meanwhile has no row, and a throw here would
    // fail the delivery and have the processor retry it for days. The id in
    // the filter keeps a checkout that lands meanwhile.
    const { count } = await this.prisma.subscription.updateMany({
      where: { id: existing.id, stripeSubscriptionId: existing.stripeSubscriptionId },
      data: {
        planId: freePlan.id,
        status: 'ACTIVE',
        stripeSubscriptionId: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
      },
    });
    if (count === 0) {
      this.logger.warn(`Subscription deleted for team ${teamId}, whose subscription changed meanwhile; nothing to change`);
      return;
    }

    this.logger.log(`Subscription deleted for team ${teamId}, reverted to Free plan`);
  }

  /** Handle Stripe webhook: invoice.paid */
  async handleInvoicePaid(stripeInvoice: any) {
    const customerId = stripeInvoice.customer;

    const sub = await this.prisma.subscription.findFirst({
      where: { stripeCustomerId: customerId },
    });
    if (!sub) return;

    await this.prisma.invoice.upsert({
      where: { stripeInvoiceId: stripeInvoice.id },
      update: {
        status: 'paid',
        amountPaid: stripeInvoice.amount_paid || 0,
        invoiceUrl: stripeInvoice.hosted_invoice_url || null,
        invoicePdf: stripeInvoice.invoice_pdf || null,
      },
      create: {
        teamId: sub.teamId,
        stripeInvoiceId: stripeInvoice.id,
        amountDue: stripeInvoice.amount_due || 0,
        amountPaid: stripeInvoice.amount_paid || 0,
        currency: stripeInvoice.currency || 'usd',
        status: 'paid',
        invoiceUrl: stripeInvoice.hosted_invoice_url || null,
        invoicePdf: stripeInvoice.invoice_pdf || null,
        periodStart: stripeInvoice.period_start
          ? new Date(stripeInvoice.period_start * 1000)
          : null,
        periodEnd: stripeInvoice.period_end
          ? new Date(stripeInvoice.period_end * 1000)
          : null,
      },
    });

    // A paid invoice ends the failure, as settleInvoicePaidExternally does for
    // PayPal and Payfyio: lift the freeze and clear the failure counters, or
    // freezeOverdueAccounts would freeze a team that has just paid.
    await this.prisma.team.updateMany({ where: { id: sub.teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });
    await this.prisma.subscription.updateMany({
      where: { id: sub.id, OR: [{ status: 'PAST_DUE' }, { firstFailureAt: { not: null } }] },
      data: { status: 'ACTIVE', retryCount: 0, lastRetryDate: null, firstFailureAt: null },
    });

    this.logger.log(`Invoice ${stripeInvoice.id} marked as paid for team ${sub.teamId}`);
  }

  /** Handle Stripe webhook: invoice.payment_failed */
  async handleInvoicePaymentFailed(stripeInvoice: any) {
    const customerId = stripeInvoice.customer;

    const sub = await this.prisma.subscription.findFirst({
      where: { stripeCustomerId: customerId },
    });
    if (!sub) return;

    // Deliveries are not ordered: a failure that arrives after the invoice was
    // paid is old news. It must not mark the invoice unpaid, start the
    // failure clock (and with it a freeze) or mail the owners.
    const known = await this.prisma.invoice.findUnique({ where: { stripeInvoiceId: stripeInvoice.id } });
    if (known?.status === 'paid') {
      this.logger.log(`Late payment failure for paid invoice ${stripeInvoice.id} (team ${sub.teamId}); ignored`);
      return;
    }

    // The filter keeps a payment recorded between the read and this write.
    if (known) {
      await this.prisma.invoice.updateMany({
        where: { stripeInvoiceId: stripeInvoice.id, status: { not: 'paid' } },
        data: { status: 'unpaid' },
      });
    } else {
      // update {}: a payment recorded meanwhile stays paid.
      await this.prisma.invoice.upsert({
        where: { stripeInvoiceId: stripeInvoice.id },
        update: {},
        create: {
          teamId: sub.teamId,
          stripeInvoiceId: stripeInvoice.id,
          amountDue: stripeInvoice.amount_due || 0,
          amountPaid: 0,
          currency: stripeInvoice.currency || 'usd',
          status: 'unpaid',
          invoiceUrl: stripeInvoice.hosted_invoice_url || null,
          invoicePdf: stripeInvoice.invoice_pdf || null,
          periodStart: stripeInvoice.period_start ? new Date(stripeInvoice.period_start * 1000) : null,
          periodEnd: stripeInvoice.period_end ? new Date(stripeInvoice.period_end * 1000) : null,
        },
      });
    }

    // Stamp firstFailureAt on initial Stripe-initiated failure if not already set
    if (!sub.firstFailureAt) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { firstFailureAt: new Date() },
      });
    }

    this.logger.warn(`Invoice payment failed for team ${sub.teamId}: ${stripeInvoice.id}`);

    // The payment intent is only an object when the event carries it expanded.
    const actionRequired = needsCardholderAction(undefined, stripeInvoice?.payment_intent?.status);
    await this.notifyPaymentFailed({
      teamId: sub.teamId,
      eventKey: `inv:${stripeInvoice.id}:${stripeInvoice.attempt_count ?? 0}`,
      amountCents: stripeInvoice.amount_due || 0,
      currency: stripeInvoice.currency || 'usd',
      actionRequired,
    });
  }

  /** Get user's active team ID */
  async getUserActiveTeamId(userId: string): Promise<string> {
    const teamId = await activeTeamOf(this.prisma, userId);
    if (!teamId) throw new NotFoundException(coded('NO_ACTIVE_TEAM', 'No active team'));
    return teamId;
  }

  /** Get subscription with membership check */
  async getTeamSubscriptionForUser(teamId: string, userId: string) {
    const role = await this.assertCanViewBilling(teamId, userId);
    const sub = await this.getTeamSubscription(teamId);
    // The UI shows billing forms read-only for callers the server would answer with 403.
    const canManage = await this.assertTeamOwner(teamId, userId).then(() => true, () => false);
    return sub ? { ...redactSubscriptionForRole(sub, role), canManage } : sub;
  }

  /** Assert caller is team member (public wrapper) */
  async verifyTeamMembership(teamId: string, userId: string): Promise<void> {
    await this.assertTeamMember(teamId, userId);
  }

  /** Member, and — as far as ORG_PERMISSIONS_ENFORCED reaches — holder of canViewBilling. */
  async verifyCanViewBilling(teamId: string, userId: string): Promise<void> {
    await this.assertCanViewBilling(teamId, userId);
  }

  /**
   * Billing is managed by the OWNER, and by a role whose stored
   * canManageBilling flag says so (off for ADMIN and MEMBER unless the owner
   * turned it on).
   */
  private async assertTeamOwner(teamId: string, userId: string) {
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    if (m.role !== 'OWNER' && !(await grantedByRole(this.prisma, teamId, m.role, 'canManageBilling'))) {
      throw new ForbiddenException(coded('BILLING_OWNER_ONLY', 'Only the team owner can manage billing'));
    }
  }

  /**
   * Reading billing (subscription, usage, invoices, costs) used to need
   * membership only, while the role-permissions page showed canViewBilling as
   * off for members. The flag is applied as far as ORG_PERMISSIONS_ENFORCED
   * allows: logged first, denied once the operator switches to enforce.
   */
  private async assertCanViewBilling(teamId: string, userId: string): Promise<TeamMemberRole> {
    // Only a string is an id: `?teamId[not]=x` arrives as an object, which Prisma reads as an operator.
    if (typeof teamId !== 'string' || !teamId) throw new ForbiddenException(coded('TEAM_NOT_SPECIFIED', 'No team specified'));
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
    await requireRolePermission(this.prisma, this.logger, { teamId, userId, role: m.role, key: 'canViewBilling' });
    return m.role;
  }

  private async assertTeamMember(teamId: string, userId: string) {
    // Only a string is an id: `?teamId[not]=x` arrives as an object, which Prisma reads as an operator.
    if (typeof teamId !== 'string' || !teamId) throw new ForbiddenException(coded('TEAM_NOT_SPECIFIED', 'No team specified'));
    const m = await this.prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId, userId } },
    });
    if (!m) throw new ForbiddenException(coded('NOT_TEAM_MEMBER', 'Not a member of this team'));
  }

  // ── Setup Intent & Payment Method ────────────────────

  /** Create a SetupIntent for adding a card on-site */
  async createSetupIntent(teamId: string, userId: string) {
    await this.assertTeamOwner(teamId, userId);

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub) throw new BadRequestException(coded('SUBSCRIPTION_NOT_FOUND', 'No subscription found'));

    const team = await this.prisma.team.findUnique({ where: { id: teamId } });
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!team || !user) throw new NotFoundException(coded('BILLING_ACCOUNT_NOT_FOUND', 'Team or user not found'));

    // A stored id Stripe no longer knows (17 teams on 2026-11-06, test-mode leftovers) used to
    // make this a 500; getOrCreateCustomer replaces it and we persist the new one.
    const customer = await this.stripe.getOrCreateCustomer({
      teamId,
      teamName: team.name,
      email: user.email,
      existingCustomerId: sub.stripeCustomerId,
    });
    const customerId = customer.id;
    if (customerId !== sub.stripeCustomerId) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { stripeCustomerId: customerId },
      });
    }

    const intent = await this.stripe.createSetupIntent(customerId);
    return { clientSecret: intent.client_secret, customerId };
  }

  /**
   * Attach a card after SetupIntent confirmation. It becomes the default unless
   * the caller asks otherwise and the team already has a default card.
   */
  async attachPaymentMethod(teamId: string, userId: string, paymentMethodId: string, makeDefault = true) {
    await this.assertTeamOwner(teamId, userId);

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub?.stripeCustomerId) throw new BadRequestException(coded('BILLING_CUSTOMER_NOT_FOUND', 'No Stripe customer found'));

    // Reject non-credit cards (debit, prepaid, unknown)
    const pm = await this.stripe.retrievePaymentMethod(paymentMethodId);
    if (pm.card?.funding !== 'credit') {
      throw new BadRequestException(
        coded('CREDIT_CARD_REQUIRED', 'Only credit cards are accepted. Please use a credit card to continue.'),
      );
    }

    await this.stripe.attachPaymentMethod(sub.stripeCustomerId, paymentMethodId);
    const keepCurrentDefault =
      makeDefault === false && !!(await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId).catch(() => null));
    if (!keepCurrentDefault) {
      await this.stripe.setDefaultPaymentMethod(sub.stripeCustomerId, paymentMethodId);
    }
    this.logger.log(`Payment method ${paymentMethodId} attached for team ${teamId}`);

    return { success: true };
  }

  // ── Saved cards ──────────────────────────────────────

  private cardRequired(plan: { displayName?: string; name: string }) {
    return new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      code: 'card_required',
      message: `Add a card and make it your default before choosing the ${plan.displayName || plan.name} plan.`,
      details: { reason: 'choose_plan', plan: plan.displayName || plan.name },
    });
  }

  /** A paid plan change for a team billed by a processor subscription: handled by support, never charged here. */
  private processorSubscriptionPlanChange(plan: { displayName?: string; name: string }) {
    return new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      code: 'processor_subscription',
      message: `This subscription is billed as a recurring card subscription; contact support to move to ${plan.displayName || plan.name}.`, details: { plan: plan.displayName || plan.name },
    });
  }

  /** What the team owes: unpaid invoices, a failed renewal, a failed upgrade still being retried. */
  private async outstandingBalance(teamId: string, sub: any) {
    const rows = await this.prisma.invoice.findMany({
      where: { teamId, status: { in: UNPAID_INVOICE_STATUSES } },
      orderBy: { createdAt: 'asc' },
    });
    const invoices = (rows as any[])
      .map((inv) => ({
        id: inv.id as string,
        stripeInvoiceId: (inv.stripeInvoiceId ?? null) as string | null,
        amount: invoiceOutstanding(inv),
        currency: (inv.currency || 'usd') as string,
      }))
      .filter((i) => i.amount > 0);
    const pendingUpgrade: number = sub?.pendingPlanId && (sub.pendingAmountDue ?? 0) > 0 ? sub.pendingAmountDue : 0;
    // A renewal that failed leaves no invoice; the debt is the plan's own price (owner, 2026-11-20).
    const renewal =
      sub?.status === 'PAST_DUE' && !pendingUpgrade && (sub.plan?.priceMonthly ?? 0) > 0
        ? this.withStudentDiscount(sub.plan.priceMonthly, sub.studentDiscountPercent)
        : 0;
    const invoiceTotal = invoices.reduce((s, i) => s + i.amount, 0);
    return { invoices, renewal, pendingUpgrade, total: invoiceTotal + renewal };
  }

  /** Whether the team's last card may be removed, and why not. */
  private async cardRemovalPolicy(teamId: string, sub: any) {
    const plan = sub?.plan;
    const cardRequired = planMustKeepCard(plan);
    if (cardRequired) {
      return {
        cardRequired,
        lastCardRemovable: false,
        lastCardReason: `Your ${plan.displayName || plan.name} plan needs a card on file. Add another card before removing this one, or move to the Free plan first.` as string | null,
      };
    }
    const owed = await this.outstandingBalance(teamId, sub);
    if (owed.total > 0 || owed.pendingUpgrade > 0) {
      return {
        cardRequired,
        lastCardRemovable: false,
        lastCardReason: 'Pay your outstanding balance before removing your last card.' as string | null,
      };
    }
    return { cardRequired, lastCardRemovable: true, lastCardReason: null as string | null };
  }

  /**
   * Whether the dashboard must hold this organization on its billing page until a card is added.
   * Any member may ask; the answer names no billing detail. `cardRequired` is true only when the
   * plan needs a card, payments are configured and the processor said there is none: a lookup that
   * fails never locks anyone out.
   */
  async cardGate(teamId: string, userId: string): Promise<{ cardRequired: boolean; canAddCard: boolean }> {
    await this.assertTeamMember(teamId, userId);
    const canAddCard = await this.assertTeamOwner(teamId, userId).then(() => true, () => false);
    const open = { cardRequired: false, canAddCard };
    // Off until the operator turns it on: it closes the dashboard to every member of a team
    // without a card, so those organizations are told before it applies.
    if (process.env.CARD_REQUIRED_GATE !== 'true') return open;
    if (!this.stripe.isEnabled()) return open;
    const sub = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
    if (!planMustKeepCard(sub?.plan)) return open;
    if (!sub?.stripeCustomerId) return { cardRequired: true, canAddCard };
    try {
      const cards = await this.stripe.listPaymentMethods(sub.stripeCustomerId);
      return { cardRequired: cards.length === 0, canAddCard };
    } catch (err: any) {
      // A customer id the account does not know holds no cards (#324); anything else is unknown.
      if (err?.code === 'resource_missing') return { cardRequired: true, canAddCard };
      this.logger.warn(`Card gate left open for team ${teamId}: ${err.message}`);
      return open;
    }
  }

  /** The card must be saved on this team's own customer; anything else is "not found". */
  private async ownedCard(customerId: string, paymentMethodId: string) {
    let pm: any;
    try {
      pm = await this.stripe.retrievePaymentMethod(paymentMethodId);
    } catch {
      throw new NotFoundException(coded('CARD_NOT_FOUND', 'Card not found'));
    }
    const owner = typeof pm?.customer === 'string' ? pm.customer : pm?.customer?.id;
    if (!owner || owner !== customerId) throw new NotFoundException(coded('CARD_NOT_FOUND', 'Card not found'));
    return pm;
  }

  /** Every saved card of the team, the default marked, plus the last-card rule for the UI. */
  async listPaymentMethods(teamId: string, userId: string) {
    await this.assertCanViewBilling(teamId, userId);
    const sub = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
    const policy = await this.cardRemovalPolicy(teamId, sub);
    if (!sub?.stripeCustomerId || !this.stripe.isEnabled()) return { methods: [], ...policy };
    try {
      const [cards, def] = await Promise.all([
        this.stripe.listPaymentMethods(sub.stripeCustomerId),
        this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId).catch(() => null),
      ]);
      return {
        methods: cards.map((pm) => ({
          id: pm.id,
          brand: pm.card?.brand || null,
          last4: pm.card?.last4 || null,
          expMonth: pm.card?.exp_month || null,
          expYear: pm.card?.exp_year || null,
          isDefault: !!def && def.id === pm.id,
        })),
        ...policy,
      };
    } catch (err: any) {
      // A customer id the live account does not know (left from another account, or
      // deleted) holds no cards: that is "no card on file", not an outage (#324). Adding
      // a card heals the id through getOrCreateCustomer.
      if (err?.code === 'resource_missing') {
        this.logger.warn(`Team ${teamId} has a customer id the payment account does not know; showing no cards`);
        return { methods: [], ...policy };
      }
      this.logger.warn(`Could not list cards for team ${teamId}: ${err.message}`);
      return { methods: [], unavailable: true, ...policy };
    }
  }

  async setDefaultPaymentMethod(teamId: string, userId: string, paymentMethodId: string) {
    await this.assertTeamOwner(teamId, userId);
    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub?.stripeCustomerId) throw new NotFoundException(coded('CARD_NOT_FOUND', 'Card not found'));
    await this.ownedCard(sub.stripeCustomerId, paymentMethodId);
    await this.stripe.setDefaultPaymentMethod(sub.stripeCustomerId, paymentMethodId);
    this.logger.log(`Default card ${paymentMethodId} set for team ${teamId}`);
    return { success: true };
  }

  /**
   * Remove a saved card. Every plan except Free keeps at least one card; a Free
   * team keeps its last card while it owes money. Removing the default promotes
   * another card first.
   */
  async removePaymentMethod(teamId: string, userId: string, paymentMethodId: string) {
    await this.assertTeamOwner(teamId, userId);
    const sub = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
    if (!sub?.stripeCustomerId) throw new NotFoundException(coded('CARD_NOT_FOUND', 'Card not found'));
    const customerId = sub.stripeCustomerId;
    await this.ownedCard(customerId, paymentMethodId);

    // Two removals at once could each see "another card is left" and end at zero cards.
    const lockKey = `billing:card-change:${teamId}`;
    let locked = true;
    try {
      locked = (await this.redis.getClient().set(lockKey, '1', 'EX', 30, 'NX')) === 'OK';
    } catch (err: any) {
      this.logger.warn(`Card change lock unavailable for team ${teamId}: ${err.message}`);
    }
    if (!locked) {
      throw new ConflictException(coded('CARD_CHANGE_IN_PROGRESS', 'Another card change for this team is in progress. Try again in a moment.'));
    }
    try {
      const cards = await this.stripe.listPaymentMethods(customerId);
      if (!cards.some((c) => c.id === paymentMethodId)) throw new NotFoundException(coded('CARD_NOT_FOUND', 'Card not found'));
      const remaining = cards.filter((c) => c.id !== paymentMethodId);
      if (remaining.length === 0) {
        const policy = await this.cardRemovalPolicy(teamId, sub);
        if (!policy.lastCardRemovable) {
          throw new BadRequestException({
            statusCode: 400,
            error: 'Bad Request',
            code: 'last_card_required',
            message: policy.lastCardReason,
            details: policy.cardRequired
              ? { reason: 'plan_needs_card', plan: sub?.plan?.displayName || sub?.plan?.name }
              : { reason: 'outstanding_balance' },
          });
        }
      } else {
        const def = await this.stripe.getDefaultPaymentMethod(customerId).catch(() => null);
        if (!def || def.id === paymentMethodId) {
          await this.stripe.setDefaultPaymentMethod(customerId, remaining[0].id);
        }
      }
      await this.stripe.detachPaymentMethod(paymentMethodId);
      this.logger.log(`Card ${paymentMethodId} removed for team ${teamId}`);
      return { success: true };
    } finally {
      await this.redis.del(lockKey).catch(() => undefined);
    }
  }

  // ── Moving to the Free plan ──────────────────────────

  private async usageSnapshot(teamId: string): Promise<UsageSnapshot> {
    const [projects, members, usage] = await Promise.all([
      // Counted as recalculateTeamUsage does: live projects, preview branches excluded.
      this.prisma.project.count({
        where: { teamId, ...PLAN_SLOT_WHERE, parentProjectId: null },
      }),
      this.prisma.teamMember.count({ where: { teamId } }),
      this.usage ? this.usage.getTeamUsage(teamId) : this.prisma.teamUsage.findUnique({ where: { teamId } }),
    ]);
    return {
      projects,
      members,
      storageBytes: BigInt(usage?.storageBytes ?? 0),
      dbSizeBytes: BigInt(usage?.dbSizeBytes ?? 0),
      apiRequestsMonth: Number(usage?.apiRequestsMonth ?? 0),
      bandwidthMonth: BigInt(usage?.bandwidthMonth ?? 0),
      mau: Number(usage?.mauCount ?? 0),
    };
  }

  /**
   * The team's plan and what it has used of it, for a reader of billing. Writes nothing and asks no payment
   * provider, unlike getTeamSubscription. `plan` is null for a team without a subscription row.
   */
  async planUsage(teamId: string, userId: string) {
    await this.assertCanViewBilling(teamId, userId);
    const [sub, usage] = await Promise.all([
      this.prisma.subscription.findUnique({ where: { teamId }, select: { plan: true } }),
      this.usageSnapshot(teamId),
    ]);
    return { plan: sub?.plan ?? null, usage };
  }

  /** When a move to Free takes effect: the end of a paid period still running, otherwise now (null). */
  private downgradeEffectiveAt(sub: any): Date | null {
    const end: Date | null = sub.stripeSubscriptionId
      ? sub.currentPeriodEnd
      : (sub.plan?.priceMonthly ?? 0) > 0
        ? sub.nextBillingDate ?? sub.currentPeriodEnd
        : null;
    return end && new Date(end).getTime() > Date.now() ? new Date(end) : null;
  }

  private async downgradeContext(teamId: string) {
    const sub: any = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
    if (!sub) throw new BadRequestException(coded('SUBSCRIPTION_NOT_FOUND', 'No subscription found'));
    if (sub.plan?.name === 'free') throw new BadRequestException(coded('ALREADY_ON_FREE_PLAN', 'You are already on the Free plan'));
    const freePlan = await this.prisma.plan.findUnique({ where: { name: 'free' } });
    if (!freePlan) throw new NotFoundException(coded('FREE_PLAN_NOT_AVAILABLE', 'The Free plan is not available'));
    const [outstanding, usage] = await Promise.all([this.outstandingBalance(teamId, sub), this.usageSnapshot(teamId)]);
    const limits = planLimitFindings(freePlan as any, usage);
    let card: { brand: string | null; last4: string | null } | null = null;
    if (sub.stripeCustomerId && this.stripe.isEnabled()) {
      const pm = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId).catch(() => null);
      if (pm) card = { brand: pm.card?.brand || null, last4: pm.card?.last4 || null };
    }
    // Only a move this flow scheduled counts (a processor subscription's own flag, or our marker).
    const scheduled =
      !!sub.cancelAtPeriodEnd && (!!sub.stripeSubscriptionId || (await this.hasScheduledDowngrade(teamId)));
    return { sub, freePlan, outstanding, limits, card, scheduled };
  }

  private describeLimit(f: LimitFinding): string {
    const fmt = (v: string) =>
      f.unit === 'bytes' ? `${(Number(v) / 1024 ** 3).toFixed(2)} GB` : Number(v).toLocaleString('en-US');
    return `${f.label}: ${fmt(f.current)} of ${fmt(f.limit)}`;
  }

  /**
   * The three steps of a move to Free, with what blocks each, for the confirmation dialog. `detailCode` and `params`
   * say what `detail` says, for the dashboard's own text; the limits are named by their `resource`.
   */
  async previewDowngrade(teamId: string, userId: string) {
    await this.assertTeamOwner(teamId, userId);
    const { sub, freePlan, outstanding, limits, card, scheduled } = await this.downgradeContext(teamId);
    const effectiveAt = this.downgradeEffectiveAt(sub);
    const needsCard = outstanding.total > 0 && !card;
    return {
      currentPlan: { name: sub.plan.name, displayName: sub.plan.displayName },
      targetPlan: { name: freePlan.name, displayName: freePlan.displayName },
      currency: 'usd',
      alreadyScheduled: scheduled,
      outstanding: {
        invoices: outstanding.invoices.map(({ id, amount, currency }) => ({ id, amount, currency })),
        renewal: outstanding.renewal,
        total: outstanding.total,
        droppedUpgrade: outstanding.pendingUpgrade,
        card,
      },
      limits,
      effectiveAt: effectiveAt ? effectiveAt.toISOString() : null,
      canProceed: !scheduled && limits.blockers.length === 0 && !needsCard,
      steps: [
        {
          key: 'pay',
          title: 'Pay outstanding invoices',
          status: outstanding.total === 0 ? 'done' : needsCard ? 'blocked' : 'pending',
          detail:
            outstanding.total === 0
              ? 'Nothing is outstanding.'
              : needsCard
                ? 'Add a card to pay the outstanding balance.'
                : `${(outstanding.total / 100).toFixed(2)} USD is charged to your default card first.`,
          detailCode: outstanding.total === 0 ? 'NOTHING_OUTSTANDING' : needsCard ? 'CARD_NEEDED' : 'CHARGED_FIRST',
          params: { amountCents: outstanding.total },
        },
        {
          key: 'limits',
          title: 'Fit within the Free plan limits',
          status: limits.blockers.length ? 'blocked' : 'done',
          detail: limits.blockers.length
            ? `Reduce first: ${limits.blockers.map((b) => this.describeLimit(b)).join('; ')}.`
            : 'Your usage fits the Free plan.',
          detailCode: limits.blockers.length ? 'REDUCE_FIRST' : 'USAGE_FITS',
          params: { plan: freePlan.displayName },
        },
        {
          key: 'switch',
          title: 'Switch to Free',
          status: 'pending',
          detail: effectiveAt
            ? `Your plan stays ${sub.plan.displayName} until ${effectiveAt.toISOString().slice(0, 10)}, then moves to Free. The remaining days are not refunded.`
            : 'Your plan moves to Free right away.',
          detailCode: effectiveAt ? 'AFTER_PERIOD' : 'RIGHT_AWAY',
          params: {
            plan: freePlan.displayName,
            currentPlan: sub.plan.displayName,
            ...(effectiveAt ? { effectiveAt: effectiveAt.toISOString() } : {}),
          },
        },
      ],
    };
  }

  // ── One charge per request, one billing change per team ──────────────────────────

  /**
   * Runs a plan change, move to Free or payment retry while holding the team's
   * billing lock, so a double click, a client retry after a timeout or a request
   * on the other API replica cannot run the same change (and its charge) twice.
   * A second request while one runs gets 409. Redis unreachable: the change runs
   * without the lock (payments keep working); the charge idempotency keys still hold.
   */
  private async withBillingChangeLock<T>(teamId: string, fn: () => Promise<T>): Promise<T> {
    const key = `billing:plan-change:${teamId}`;
    const token = randomUUID();
    let held = false;
    try {
      held = (await this.redis.getClient().set(key, token, 'EX', BILLING_CHANGE_LOCK_TTL_SECONDS, 'NX')) === 'OK';
      if (!held) {
        throw new ConflictException(coded('BILLING_CHANGE_IN_PROGRESS', 'Another billing change for this team is in progress. Try again in a moment.'));
      }
    } catch (err: any) {
      if (err instanceof ConflictException) throw err;
      this.logger.warn(`Billing change lock unavailable for team ${teamId}: ${err?.message ?? err}`);
    }
    try {
      return await fn();
    } finally {
      if (held) await this.releaseBillingChangeLock(key, token);
    }
  }

  /** Deletes the lock only while it is still ours (it may have lapsed and been taken by another request). */
  private async releaseBillingChangeLock(key: string, token: string): Promise<void> {
    const script = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
    try {
      await this.redis.getClient().eval(script, 1, key, token);
    } catch {
      await this.redis.del(key).catch(() => undefined);
    }
  }

  /**
   * A card charge a user's request starts, with an idempotency key the processor
   * keeps for 24 h: `scope` names what is paid (team, invoice or period, purpose),
   * the digest the exact request, and the attempt counter moves on only once the
   * processor has answered with a failure. So a retried or repeated request for the
   * same debt gets the first charge back instead of a second one, while a declined
   * card can be tried again (after a top-up, or with another card) at once.
   * Redis unreachable: no key, as before this guard (the request still charges).
   */
  private async chargeCardOnce(
    scope: string,
    opts: { amount: number; currency: string; customerId: string; paymentMethodId: string; metadata: Record<string, string> },
  ) {
    const attemptKey = `billing:charge-attempt:${scope}:${chargeRequestDigest(opts)}`;
    let idempotencyKey: string | undefined;
    try {
      const attempt = Number((await this.redis.get(attemptKey)) ?? 0) || 0;
      idempotencyKey = `${scope}:${chargeRequestDigest(opts)}:a${attempt}`;
    } catch (err: any) {
      this.logger.warn(`Charge attempt counter unavailable for ${scope}: ${err?.message ?? err}`);
    }
    const nextAttempt = async () => {
      if (!idempotencyKey) return;
      try {
        await this.redis.incr(attemptKey);
        await this.redis.expire(attemptKey, CHARGE_ATTEMPT_TTL_SECONDS);
      } catch (err: any) {
        this.logger.warn(`Could not move the charge attempt counter for ${scope}: ${err?.message ?? err}`);
      }
    };
    let pi: any;
    try {
      pi = await this.stripe.createPaymentIntent({ ...opts, ...(idempotencyKey ? { idempotencyKey } : {}) });
    } catch (err: any) {
      if (chargeOutcomeKnown(err)) await nextAttempt();
      throw err;
    }
    // A finished attempt that took no money (declined, needs 3-D Secure, canceled). 'processing' may still pay.
    if (pi && pi.status !== 'succeeded' && pi.status !== 'processing') await nextAttempt();
    return pi;
  }

  /** A period boundary in a charge scope: epoch ms, 0 when unset. */
  private periodStamp(d: Date | string | null | undefined): number {
    const ms = d ? new Date(d).getTime() : 0;
    return Number.isFinite(ms) ? ms : 0;
  }

  /** Charge everything the team owes to its default card; any failure stops the move. */
  private async settleOutstanding(
    teamId: string,
    sub: any,
    outstanding: { invoices: Array<{ id: string; stripeInvoiceId: string | null; amount: number; currency: string }>; renewal: number },
  ) {
    const pm = sub.stripeCustomerId
      ? await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId).catch(() => null)
      : null;
    if (!pm) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'card_required',
        message: 'Add a card to pay your outstanding balance before moving to the Free plan.',
        details: { reason: 'outstanding_balance' },
      });
    }
    // The renewal and upgrade debt, and every invoice this move would charge.
    await this.refuseCardWhilePayfyioPays([this.payfyioDebtOrderId(sub), ...outstanding.invoices.map((i) => i.id)]);
    const failed = (err: Error) =>
      new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'payment_failed',
        message: `We could not charge your card for the outstanding balance (${err.message}). Your plan has not changed. Update your card and try again.`,
        details: { reason: err.message, status: chargeOutcome(err) },
      });

    for (const inv of outstanding.invoices) {
      let reference: string | null = inv.stripeInvoiceId;
      try {
        if (inv.stripeInvoiceId?.startsWith('in_')) {
          const paid = await this.stripe.payInvoice(inv.stripeInvoiceId, pm.id);
          if (paid.status !== 'paid') throw new ChargeNotCompleted(paid.status || 'not paid');
        } else {
          const pi = await this.chargeCardOnce(`settle:${teamId}:${inv.id}`, {
            amount: inv.amount,
            currency: inv.currency,
            customerId: sub.stripeCustomerId,
            paymentMethodId: pm.id,
            metadata: { teamId, invoiceId: inv.id, type: 'downgrade_settlement' },
          });
          if (pi.status !== 'succeeded') throw new ChargeNotCompleted(pi.status);
          reference = inv.stripeInvoiceId || pi.id;
        }
      } catch (err: any) {
        this.logger.error(`Downgrade settlement failed for team ${teamId}, invoice ${inv.id}: ${err.message}`);
        throw failed(err);
      }
      const row = await this.prisma.invoice.findUnique({ where: { id: inv.id } });
      await this.prisma.invoice.update({
        where: { id: inv.id },
        data: { status: 'paid', amountPaid: row?.amountDue ?? inv.amount, stripeInvoiceId: reference },
      });
      this.recordQbSale(inv.id);
    }

    if (outstanding.renewal > 0) {
      const now = new Date();
      const nextBillingDate = new Date(now);
      nextBillingDate.setMonth(nextBillingDate.getMonth() + 1);
      let pi: any;
      try {
        // Named by the period the renewal follows: once paid, the period moves and nothing is owed.
        pi = await this.chargeCardOnce(`settle-renewal:${teamId}:${sub.id}:${this.periodStamp(sub.currentPeriodStart)}`, {
          amount: outstanding.renewal,
          currency: 'usd',
          customerId: sub.stripeCustomerId,
          paymentMethodId: pm.id,
          metadata: { teamId, subscriptionId: sub.id, type: 'downgrade_renewal' },
        });
        if (pi.status !== 'succeeded') throw new ChargeNotCompleted(pi.status);
      } catch (err: any) {
        this.logger.error(`Downgrade renewal charge failed for team ${teamId}: ${err.message}`);
        throw failed(err);
      }
      const inv = await this.prisma.invoice.create({
        data: {
          teamId,
          stripeInvoiceId: pi.id,
          amountDue: outstanding.renewal,
          amountPaid: outstanding.renewal,
          currency: 'usd',
          status: 'paid',
          periodStart: now,
          periodEnd: nextBillingDate,
          retryCount: 0,
        },
      });
      this.recordQbSale(inv.id);
      // The renewal is paid, so the period it buys runs before the move to Free.
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { currentPeriodStart: now, currentPeriodEnd: nextBillingDate, nextBillingDate },
      });
    }

    // As a successful retry does: lift the freeze and clear the failure counters.
    await this.prisma.team.updateMany({ where: { id: teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: { status: 'ACTIVE', retryCount: 0, lastRetryDate: null, firstFailureAt: null },
    });
  }

  /**
   * A move to Free scheduled by downgradeToFree is recorded in system_settings, so the
   * renewal job only ever switches teams that asked for it: a cancelAtPeriodEnd flag set
   * any other way (older rows, processor events) keeps being billed exactly as before.
   */
  private scheduledDowngradeKey(teamId: string) {
    return scheduledFreeKey(teamId);
  }

  private scheduledPlanKey(teamId: string) {
    return scheduledPlanKey(teamId);
  }

  /** A move to a cheaper paid plan at the end of the paid period, if one is scheduled. */
  async getScheduledPlanChange(teamId: string): Promise<{ planName: string; at: string } | null> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: this.scheduledPlanKey(teamId) } });
    const v = row?.value as any;
    return v && typeof v.planName === 'string' ? { planName: v.planName, at: String(v.at ?? '') } : null;
  }

  private async clearScheduledPlan(teamId: string) {
    await this.prisma.systemSetting.deleteMany({ where: { key: this.scheduledPlanKey(teamId) } });
  }

  /**
   * Business -> Pro and the like: nothing is refunded and nothing is charged now.
   * The team keeps the plan it paid for until the period ends; the renewal then
   * switches to the cheaper plan and charges its price. What is owed is paid
   * first and the usage must already fit the cheaper plan, as for Free.
   */
  private async schedulePaidDowngrade(teamId: string, userId: string, sub: any, newPlan: any, effectiveAt: Date) {
    const outstanding = await this.outstandingBalance(teamId, sub);
    if (outstanding.total > 0) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'outstanding_balance',
        message: 'Pay the outstanding balance first, then change the plan.',
      });
    }
    const { blockers } = planLimitFindings(newPlan as any, await this.usageSnapshot(teamId));
    if (blockers.length) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'over_plan_limits',
        message: `Reduce your usage to the ${newPlan.displayName} limits first. ${blockers.map((b) => this.describeLimit(b)).join('; ')}.`,
        blockers,
        // `blockers` does not pass the exception filter: the dashboard names the limits from here.
        details: { plan: newPlan.displayName, limits: blockers },
      });
    }
    // One scheduled change at a time: choosing a paid plan replaces a scheduled move to Free.
    if (sub.cancelAtPeriodEnd) {
      await this.prisma.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: false } });
    }
    await this.clearScheduledDowngrade(teamId);
    const key = this.scheduledPlanKey(teamId);
    const value = { planName: newPlan.name, at: effectiveAt.toISOString(), requestedBy: userId, requestedAt: new Date().toISOString() };
    await this.prisma.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    this.logger.log(`Team ${teamId} moves to ${newPlan.name} on ${effectiveAt.toISOString()}`);
    return {
      message: `Your plan moves to ${newPlan.displayName} on ${effectiveAt.toISOString().slice(0, 10)}`,
      scheduled: true,
      effectiveAt: effectiveAt.toISOString(),
      planName: newPlan.name,
    };
  }

  private async markScheduledDowngrade(teamId: string, at: Date, userId: string) {
    const key = this.scheduledDowngradeKey(teamId);
    const value = { at: at.toISOString(), requestedBy: userId, requestedAt: new Date().toISOString() };
    await this.prisma.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }

  private async clearScheduledDowngrade(teamId: string) {
    await this.prisma.systemSetting.deleteMany({ where: { key: this.scheduledDowngradeKey(teamId) } });
  }

  private async hasScheduledDowngrade(teamId: string): Promise<boolean> {
    return !!(await this.prisma.systemSetting.findUnique({ where: { key: this.scheduledDowngradeKey(teamId) } }));
  }

  /** Put a subscription on the Free plan now. */
  private async switchToFree(subscriptionId: string, freePlanId: string) {
    await this.prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        planId: freePlanId,
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        nextBillingDate: null,
        billingDayOfMonth: null,
        pendingPlanId: null,
        pendingAmountDue: null,
        retryCount: 0,
        lastRetryDate: null,
        firstFailureAt: null,
      },
    });
  }

  /**
   * Move to Free in the owner's order (2026-11-20): (a) pay what is owed with
   * the default card, (b) fit within the Free limits (projects, members,
   * storage, database size; monthly counters only warn), (c) switch — at the
   * end of a paid period still running, otherwise now. Nothing is deleted.
   */
  async downgradeToFree(teamId: string, userId: string) {
    return this.withBillingChangeLock(teamId, () => this.downgradeToFreeLocked(teamId, userId));
  }

  private async downgradeToFreeLocked(teamId: string, userId: string) {
    await this.assertTeamOwner(teamId, userId);
    const { sub, freePlan, outstanding, scheduled } = await this.downgradeContext(teamId);
    if (scheduled) {
      const at = this.downgradeEffectiveAt(sub);
      return {
        message: at ? `Your plan already moves to Free on ${at.toISOString().slice(0, 10)}` : 'Your plan already moves to Free',
        scheduled: true,
        effectiveAt: at ? at.toISOString() : null,
      };
    }

    // (a) Pay outstanding invoices first.
    if (outstanding.total > 0) await this.settleOutstanding(teamId, sub, outstanding);

    // (b) Usage within the Free limits, measured now.
    const { blockers } = planLimitFindings(freePlan as any, await this.usageSnapshot(teamId));
    if (blockers.length) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'over_free_limits',
        message: `Reduce your usage to the Free plan limits first. ${blockers.map((b) => this.describeLimit(b)).join('; ')}.`,
        blockers,
        details: { limits: blockers },
      });
    }

    // (c) Switch. A failed upgrade still being retried never happened: it is dropped, not charged.
    await this.clearScheduledPlan(teamId);
    const fresh: any = await this.prisma.subscription.findUnique({ where: { id: sub.id }, include: { plan: true } });
    const effectiveAt = this.downgradeEffectiveAt(fresh ?? sub);
    if (sub.stripeSubscriptionId) await this.stripe.cancelSubscription(sub.stripeSubscriptionId);
    if (effectiveAt) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { cancelAtPeriodEnd: true, pendingPlanId: null, pendingAmountDue: null },
      });
      if (!sub.stripeSubscriptionId) await this.markScheduledDowngrade(teamId, effectiveAt, userId);
    } else {
      await this.switchToFree(sub.id, freePlan.id);
      await this.clearScheduledDowngrade(teamId);
    }
    if (outstanding.pendingUpgrade > 0) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { status: 'ACTIVE', retryCount: 0, lastRetryDate: null, firstFailureAt: null },
      });
      await this.prisma.team.updateMany({ where: { id: teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });
    }

    this.logger.log(`Team ${teamId} moves to Free ${effectiveAt ? `on ${effectiveAt.toISOString()}` : 'now'}`);
    this.realtime.publish({
      entityType: 'billing', action: 'subscription_canceled', entityId: teamId,
      actorUserId: userId, teamId,
    }).catch(() => {});
    return {
      message: effectiveAt
        ? `Your plan moves to Free on ${effectiveAt.toISOString().slice(0, 10)}`
        : 'Your plan is now Free',
      scheduled: !!effectiveAt,
      effectiveAt: effectiveAt ? effectiveAt.toISOString() : null,
    };
  }

  // ── Subscription Management ──────────────────────────

  /** Cancel = move to Free at the end of the paid period, through the same checks. */
  async cancelSubscription(teamId: string, userId: string) {
    return this.downgradeToFree(teamId, userId);
  }

  /**
   * Called right before an organization is deleted. Its rows cascade away with it, and a subscription
   * still running at the payment processor would go on charging the card with nobody able to stop it.
   * When the processor does not confirm, the delete is refused and nothing has changed.
   */
  async endProcessorSubscription(teamId: string): Promise<void> {
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      select: { stripeSubscriptionId: true },
    });
    if (!sub?.stripeSubscriptionId) return; // prepaid or Free: nothing renews without the row
    try {
      await this.stripe.endSubscriptionNow(sub.stripeSubscriptionId);
    } catch (err: any) {
      this.logger.error(`Subscription of team ${teamId} not ended, team delete refused: ${err?.message ?? err}`);
      throw new ServiceUnavailableException(
        coded('ORGANIZATION_SUBSCRIPTION_CANCEL_FAILED', 'The subscription of this organization could not be cancelled right now, so the organization was not deleted. Try again in a few minutes.'),
      );
    }
    this.logger.log(`Subscription of team ${teamId} ended because the team is being deleted`);
  }

  /** Resume a subscription that was set to move to Free */
  async resumeSubscription(teamId: string, userId: string) {
    await this.assertTeamOwner(teamId, userId);

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub?.stripeSubscriptionId) {
      // Prepaid billing: the scheduled move is only a flag the renewal job reads.
      if (sub && !sub.cancelAtPeriodEnd && (await this.getScheduledPlanChange(teamId))) {
        await this.clearScheduledPlan(teamId);
        this.logger.log(`Scheduled plan change undone for team ${teamId}`);
        return { message: 'Subscription resumed' };
      }
      if (!sub?.cancelAtPeriodEnd) throw new BadRequestException(coded('NO_SCHEDULED_PLAN_CHANGE', 'No scheduled change to undo'));
      await this.prisma.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: false } });
      await this.clearScheduledDowngrade(teamId);
      this.logger.log(`Scheduled move to Free undone for team ${teamId}`);
      return { message: 'Subscription resumed' };
    }

    await this.stripe.resumeSubscription(sub.stripeSubscriptionId);
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: { cancelAtPeriodEnd: false },
    });

    this.logger.log(`Subscription resumed for team ${teamId}`);
    this.realtime.publish({
      entityType: 'billing', action: 'subscription_resumed', entityId: teamId,
      actorUserId: userId, teamId,
    }).catch(() => {});
    return { message: 'Subscription resumed' };
  }

  /** Change subscription plan */
  /**
   * Change plan with PREPAID model:
   * 1. Charge immediately (no trial)
   * 2. Calculate proration credit from previous plan
   * 3. Set nextBillingDate for recurring charge
   * 4. Create invoice record
   */
  async changePlan(teamId: string, userId: string, newPlanName: string) {
    return this.withBillingChangeLock(teamId, () => this.changePlanLocked(teamId, userId, newPlanName));
  }

  private async changePlanLocked(teamId: string, userId: string, newPlanName: string) {
    await this.assertTeamOwner(teamId, userId);

    let newPlan = await this.getPlanByName(newPlanName);
    this.assertSelfServePlan(newPlan);
    // Moving to Free has its own order: pay what is owed, fit the limits, then switch.
    if (newPlan.name === 'free') return this.downgradeToFreeLocked(teamId, userId);
    if (!newPlan.stripePriceId) {
      if (!this.stripe.isEnabled() || newPlan.priceMonthly <= 0) {
        throw new BadRequestException(coded('PLAN_WITHOUT_PRICE', `Plan "${newPlanName}" has no Stripe price`, { plan: newPlanName }));
      }
      newPlan = await this.ensureStripePlanArtifacts(newPlan);
    }

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub) {
      throw new BadRequestException(coded('NO_ACTIVE_SUBSCRIPTION', 'No active subscription found'));
    }

    const currentPlan = await this.prisma.plan.findUnique({ where: { id: sub.planId } });
    if (!currentPlan) {
      throw new NotFoundException(coded('CURRENT_PLAN_NOT_FOUND', 'Current plan not found'));
    }

    if (currentPlan.id === newPlan.id) {
      return { message: `You are already on ${newPlan.displayName}` };
    }

    // A processor subscription keeps billing its own price, and its next update event would
    // set the plan back: a charge here would buy a plan the customer then loses. Upgrades
    // are refused like downgrades; the move to Free (above) cancels the subscription itself.
    if (sub.stripeSubscriptionId) throw this.processorSubscriptionPlanChange(newPlan);

    // A cheaper paid plan takes effect when the paid period ends (owner request, 2026-11-24).
    if (newPlan.priceMonthly < currentPlan.priceMonthly) {
      const effectiveAt = this.downgradeEffectiveAt({ ...sub, plan: currentPlan });
      if (effectiveAt) return this.schedulePaidDowngrade(teamId, userId, sub, newPlan, effectiveAt);
      // No paid period running: the cheaper plan is bought now, like any other change below.
    }

    if (!sub?.stripeCustomerId) {
      throw this.cardRequired(newPlan);
    }

    const pm = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId);
    if (!pm) {
      throw this.cardRequired(newPlan);
    }

    // Calculate proration credit (remaining value from current plan)
    const prorationCredit = this.calculateProrationCredit(
      currentPlan.priceMonthly,
      sub.currentPeriodStart || new Date(),
      sub.currentPeriodEnd || new Date(),
    );

    // Calculate amount to charge immediately (after any student discount)
    const amountDue = Math.max(
      0,
      this.withStudentDiscount(newPlan.priceMonthly, sub.studentDiscountPercent) - prorationCredit,
    );

    // Calculate next billing date (same day of month, next month; 29-31 fall on a short month's last day)
    const now = new Date();
    const billingDayOfMonth = now.getDate();
    const nextBillingDate = nextBillingDateAfter(now, billingDayOfMonth);
    nextBillingDate.setHours(now.getHours(), 0, 0, 0);

    if (amountDue > 0) await this.refuseCardWhilePayfyioPays([this.payfyioDebtOrderId({ ...sub, plan: currentPlan })]);

    // Invoice exists as soon as the plan change is initiated (open → paid or unpaid).
    const upgradeInvoice = await this.prisma.invoice.create({
      data: {
        teamId,
        stripeInvoiceId: null,
        amountDue,
        amountPaid: 0,
        currency: 'usd',
        status: amountDue > 0 ? 'open' : 'paid',
        periodStart: now,
        periodEnd: nextBillingDate,
        retryCount: 0,
      },
    });

    // PREPAID: Charge immediately when there is an amount due
    let paymentIntent: any;
    if (amountDue > 0) {
      try {
        // Named by the move (from, to) and the period it starts from; the digest adds amount and card.
        const scope = `upgrade:${teamId}:${sub.planId}:${newPlan.id}:${this.periodStamp(sub.currentPeriodStart)}`;
        paymentIntent = await this.chargeCardOnce(scope, {
          amount: amountDue,
          currency: 'usd',
          customerId: sub.stripeCustomerId,
          paymentMethodId: pm.id,
          metadata: {
            teamId,
            planId: newPlan.id,
            type: 'plan_upgrade',
          },
        });

        if (paymentIntent.status !== 'succeeded') {
          throw new BadRequestException(
            coded('PAYMENT_NOT_COMPLETED', `Payment failed: ${paymentIntent.status}. Please check your payment method.`, { status: outcomeOfStatus(paymentIntent.status) }),
          );
        }
      } catch (err: any) {
        this.logger.error(`Payment failed for team ${teamId}: ${err.message}`);
        // A failed charge must not leave an invoice behind — drop the draft so
        // the user only ever has the invoice once payment actually succeeds.
        await this.prisma.invoice.delete({ where: { id: upgradeInvoice.id } }).catch(() => {});
        // A customer already on a paid plan keeps it, ACTIVE, exactly as it was:
        // a declined upgrade is not a missed renewal, so no freeze clock, no
        // PAST_DUE and no automatic retry of the upgrade. They can try again.
        if (currentPlan.priceMonthly > 0) {
          throw new BadRequestException(coded('PAYMENT_FAILED_PLAN_UNCHANGED', `Payment failed: ${err.message}. You are still on ${currentPlan.displayName}.`, { reason: err.message, status: chargeOutcome(err), plan: currentPlan.displayName }));
        }
        const firstFailureAt = sub.firstFailureAt ?? new Date();
        await this.prisma.subscription.update({
          where: { id: sub.id },
          data: {
            pendingPlanId: newPlan.id,
            pendingAmountDue: amountDue,
            firstFailureAt,
            lastRetryDate: new Date(),
            retryCount: { increment: 1 },
            status: 'PAST_DUE',
          },
        });
        throw new BadRequestException(coded('PAYMENT_FAILED_REASON', `Payment failed: ${err.message}`, { reason: err.message, status: chargeOutcome(err) }));
      }
    }

    // Update subscription (paid path or $0 upgrade)
    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: {
        planId: newPlan.id,
        status: 'ACTIVE',
        currentPeriodStart: now,
        currentPeriodEnd: nextBillingDate,
        nextBillingDate,
        billingDayOfMonth,
        retryCount: 0,
        lastRetryDate: null,
        firstFailureAt: null,
        pendingPlanId: null,
        pendingAmountDue: null,
        // An upgrade undoes a scheduled move to Free (prepaid billing; a processor subscription keeps its own flag).
        ...(sub.stripeSubscriptionId ? {} : { cancelAtPeriodEnd: false }),
      },
    });

    await this.prisma.invoice.update({
      where: { id: upgradeInvoice.id },
      data: {
        stripeInvoiceId: paymentIntent?.id || null,
        amountPaid: amountDue,
        status: 'paid',
      },
    });
    this.recordQbSale(upgradeInvoice.id);
    if (!sub.stripeSubscriptionId) {
      await this.clearScheduledDowngrade(teamId).catch((e: any) =>
        this.logger.warn(`Could not clear a scheduled move to Free for team ${teamId}: ${e.message}`),
      );
      await this.clearScheduledPlan(teamId).catch((e: any) =>
        this.logger.warn(`Could not clear a scheduled plan change for team ${teamId}: ${e.message}`),
      );
    }

    // Ensure team account is active
    await this.prisma.team.update({
      where: { id: teamId },
      data: { accountStatus: 'ACTIVE' },
    });

    this.logger.log(
      `Team ${teamId} upgraded to ${newPlanName}. Charged $${(amountDue / 100).toFixed(2)} (proration credit: $${(prorationCredit / 100).toFixed(2)})`,
    );
    this.realtime.publish({
      entityType: 'billing', action: 'plan_changed', entityId: teamId,
      actorUserId: userId, teamId,
      payload: { planName: newPlan.displayName },
    }).catch(() => {});

    return {
      message: `Plan upgraded to ${newPlan.displayName}`,
      billing: {
        dueNow: amountDue,
        charged: amountDue,
        prorationCredit,
        nextBillingDate: nextBillingDate.toISOString(),
        currency: 'usd',
      },
    };
  }

  /**
   * Calculate proration credit: remaining value from current plan
   * based on unused days in the current billing period.
   */
  private calculateProrationCredit(
    currentPlanPrice: number,
    periodStart: Date,
    periodEnd: Date,
  ): number {
    const now = new Date();
    const totalMs = periodEnd.getTime() - periodStart.getTime();
    const remainingMs = periodEnd.getTime() - now.getTime();

    if (remainingMs <= 0 || totalMs <= 0) {
      return 0;
    }

    const remainingRatio = remainingMs / totalMs;
    const credit = Math.round(currentPlanPrice * remainingRatio);

    return Math.max(0, credit);
  }

  /**
   * An organization on the Free plan whose first upgrade could not be charged owes nothing: only an unpaid renewal
   * freezes an account (pricing page). After the three days of retries the upgrade is dropped and the organization
   * stays on Free. This also lifts the freeze from organizations that were frozen for such an upgrade earlier.
   */
  private async dropUnpaidUpgradesFromFree(cutoff: Date): Promise<void> {
    const unpaid = await this.prisma.subscription.findMany({
      where: {
        firstFailureAt: { not: null, lt: cutoff },
        pendingPlanId: { not: null },
        stripeSubscriptionId: null,
        plan: { priceMonthly: { lte: 0 } },
      },
      include: { plan: true },
    });
    for (const sub of unpaid) {
      try {
        // A payment for it is open or on its way: decide tomorrow.
        if (await this.payfyioHold([this.payfyioDebtOrderId(sub)])) continue;
        // The conditions are repeated in the write: the upgrade may have been paid meanwhile.
        const { count } = await this.prisma.subscription.updateMany({
          where: { id: sub.id, planId: sub.planId, pendingPlanId: sub.pendingPlanId, firstFailureAt: sub.firstFailureAt },
          data: { status: 'ACTIVE', pendingPlanId: null, pendingAmountDue: null, retryCount: 0, lastRetryDate: null, firstFailureAt: null },
        });
        if (count === 0) continue;
        await this.prisma.team.updateMany({ where: { id: sub.teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });
        this.logger.log(`Team ${sub.teamId}: unpaid upgrade dropped after three days; the organization stays on Free`);
      } catch (err: any) {
        this.logger.error(`Could not drop the unpaid upgrade of team ${sub.teamId}: ${err?.message ?? err}`);
      }
    }
  }

  /** Freeze accounts whose first renewal failure is more than 3 days old */
  private async freezeOverdueAccounts(): Promise<void> {
    const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await this.dropUnpaidUpgradesFromFree(cutoff);
    const overdue = await this.prisma.subscription.findMany({
      where: {
        firstFailureAt: { not: null, lt: cutoff },
        team: { accountStatus: 'ACTIVE' },
        // Nothing was bought yet: see dropUnpaidUpgradesFromFree.
        NOT: { pendingPlanId: { not: null }, plan: { priceMonthly: { lte: 0 } } },
      },
      select: { id: true, teamId: true, firstFailureAt: true },
    });

    for (const sub of overdue) {
      await this.prisma.team.update({
        where: { id: sub.teamId },
        data: { accountStatus: 'FROZEN' },
      });
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: { status: 'PAST_DUE' },
      });
      this.logger.warn(
        `Account frozen for team ${sub.teamId} (time-based): firstFailureAt=${sub.firstFailureAt?.toISOString()}`,
      );
      await this.notifyAccountFrozen(sub.teamId, `frozen:${sub.id}:${sub.firstFailureAt?.getTime() ?? 0}`);
    }
  }

  /**
   * Charge recurring subscriptions (called by the daily job). Selects the
   * renewals due today (billing days 29-31 count on a short month's last day),
   * renewals missed within the last RENEWAL_CATCH_UP_DAYS (the job did not run,
   * or ran before the day began), and the failed ones still being retried.
   * A renewal whose paid period already started on or after its due day is
   * skipped: it has been charged.
   */
  async processRecurringCharges(): Promise<{
    processed: number;
    succeeded: number;
    failed: number;
    details: Array<{ teamId: string; status: 'success' | 'failed' | 'retry' | 'frozen'; message?: string }>;
  }> {
    // Freeze accounts that have had an unresolved failure for 3+ days
    await this.freezeOverdueAccounts();

    const today = new Date();
    const dueDays = billingDaysDueOn(today);
    const startOfLocalDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const graceStart = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const catchUpFrom = new Date(today.getTime() - RENEWAL_CATCH_UP_DAYS * 24 * 60 * 60 * 1000);

    const scheduled = await this.prisma.subscription.findMany({
      where: {
        status: 'ACTIVE',
        team: { accountStatus: 'ACTIVE' },
        pendingPlanId: null,
        // A processor subscription is billed by the processor; a plan without a price is not charged.
        stripeSubscriptionId: null,
        plan: { priceMonthly: { gt: 0 } },
        OR: [
          { billingDayOfMonth: { in: dueDays } },
          { billingDayOfMonth: { not: null }, nextBillingDate: { lte: today, gte: catchUpFrom } },
        ],
      },
      include: { team: true, plan: true },
    });

    const retryCandidates = await this.prisma.subscription.findMany({
      where: {
        team: { accountStatus: 'ACTIVE' },
        firstFailureAt: { not: null, gte: graceStart },
        retryCount: { lt: 3 },
        OR: [{ pendingPlanId: { not: null } }, { status: 'PAST_DUE' }],
      },
      include: { team: true, plan: true },
    });

    const byId = new Map<string, (typeof scheduled)[number]>();
    for (const s of scheduled) byId.set(s.id, s);
    for (const s of retryCandidates) {
      if (!byId.has(s.id)) byId.set(s.id, s);
    }

    this.logger.log(
      `Processing recurring/retry charges for day ${today.getDate()} (billing days ${dueDays.join(',')}). Unique subscriptions: ${byId.size}`,
    );

    const results: Array<{ teamId: string; status: 'success' | 'failed' | 'retry' | 'frozen'; message?: string }> =
      [];
    let succeeded = 0;
    let failed = 0;
    let skipped = 0;

    for (const sub of byId.values()) {
      if (sub.lastRetryDate && sub.lastRetryDate >= startOfLocalDay) {
        skipped++;
        continue;
      }
      const due = renewalDueDate(sub.nextBillingDate, today);
      const pendingUpgrade = sub.pendingPlanId != null && (sub.pendingAmountDue ?? 0) > 0;
      if (!pendingUpgrade && alreadyChargedForDue(sub.currentPeriodStart, due)) {
        this.logger.log(`Renewal for team ${sub.teamId} due ${due.toISOString()} already charged; skipped`);
        skipped++;
        continue;
      }
      // A Payfyio checkout for this subscription's failed renewal or upgrade is open or its
      // payment is in flight: no card charge today, and no failure is recorded for it.
      // A scheduled renewal has no debt order and is never skipped (null when Payfyio is off).
      if (await this.payfyioHold([this.payfyioDebtOrderId(sub)])) {
        this.logger.log(`Recurring charge for team ${sub.teamId} skipped today: a Payfyio payment is open`);
        skipped++;
        continue;
      }
      try {
        const result = await this.chargeSubscription(sub.teamId, sub.id, due);
        results.push(result);
        if (result.status === 'success') {
          await this.alerts?.resolve(`billing_renewal_not_attempted:${sub.id}`);
          succeeded++;
        } else {
          failed++;
        }
      } catch (err: any) {
        this.logger.error(`Failed to process subscription ${sub.id}: ${err.message}`);
        // No card on file, or a customer the processor does not know: nothing changes on the
        // subscription, so without an alert the plan stays paid for and unbilled unnoticed.
        await this.alerts?.raise({
          kind: `billing_renewal_not_attempted:${sub.id}`,
          severity: 'warning',
          title: `A renewal for team ${sub.teamId} could not be charged`,
          detail: `The plan stays active and nothing was charged: ${err.message}`,
          metadata: { teamId: sub.teamId, subscriptionId: sub.id },
        });
        results.push({
          teamId: sub.teamId,
          status: 'failed',
          message: err.message,
        });
        failed++;
      }
    }

    return {
      processed: byId.size - skipped,
      succeeded,
      failed,
      details: results,
    };
  }

  /**
   * Charge a single subscription (for recurring billing or retry)
   * Implements 3-day retry logic and account freeze.
   *
   * `due` is the renewal's due date; its month names the cycle. The charge
   * carries an idempotency key per cycle and attempt, and a succeeded charge is
   * remembered (Redis) until it is recorded, so a database error after the
   * processor took the money is never treated as a failed payment and is never
   * charged a second time: the next run records it instead.
   */
  private async chargeSubscription(
    teamId: string,
    subscriptionId: string,
    due: Date = new Date(),
  ): Promise<{ teamId: string; status: 'success' | 'failed' | 'retry' | 'frozen'; message?: string }> {
    const sub = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: { plan: true, team: true },
    });

    if (!sub) {
      throw new NotFoundException(`Subscription not found: ${subscriptionId}`);
    }

    // A move to Free was scheduled for the end of the paid period: switch instead of charging.
    // Usage over the Free limits does not stop it; nothing is deleted, quotas stop new use.
    if (sub.cancelAtPeriodEnd && !sub.stripeSubscriptionId && (await this.hasScheduledDowngrade(sub.teamId))) {
      const freePlan = await this.prisma.plan.findUnique({ where: { name: 'free' } });
      if (freePlan) {
        await this.switchToFree(sub.id, freePlan.id);
        await this.clearScheduledDowngrade(sub.teamId);
        this.logger.log(`Team ${teamId} moved to the Free plan at the end of its paid period`);
        return { teamId, status: 'success', message: 'Moved to the Free plan as scheduled' };
      }
    }

    // A cheaper paid plan was scheduled for the end of the paid period: switch, then charge its price.
    if (!sub.stripeSubscriptionId && !sub.cancelAtPeriodEnd) {
      const planChange = await this.getScheduledPlanChange(sub.teamId);
      if (planChange) {
        const target = await this.prisma.plan.findUnique({ where: { name: planChange.planName } });
        if (target && target.id !== sub.planId && target.priceMonthly > 0) {
          await this.prisma.subscription.update({
            where: { id: sub.id },
            data: { planId: target.id, pendingPlanId: null, pendingAmountDue: null },
          });
          (sub as any).planId = target.id;
          (sub as any).plan = target;
          (sub as any).pendingPlanId = null;
          (sub as any).pendingAmountDue = null;
          this.logger.log(`Team ${teamId} moved to the ${target.name} plan at the end of its paid period`);
        }
        await this.clearScheduledPlan(sub.teamId);
      }
    }

    if (!sub.stripeCustomerId) {
      throw new BadRequestException(coded('PAYMENT_METHOD_MISSING', 'No payment method on file'));
    }

    const hasPendingUpgrade =
      sub.pendingPlanId != null &&
      sub.pendingAmountDue != null &&
      sub.pendingAmountDue > 0;
    const amountDue = hasPendingUpgrade
      ? sub.pendingAmountDue!
      : this.withStudentDiscount(sub.plan.priceMonthly, sub.studentDiscountPercent);

    const cycle = billingCycleKey(due);
    // The pending upgrade is named by its failure episode, so a later upgrade to the same plan is a new charge.
    const chargeName = hasPendingUpgrade
      ? `pend-${sub.id}-${sub.pendingPlanId}-${sub.firstFailureAt?.getTime() ?? 0}`
      : `rec-${sub.id}-${cycle}`;
    const chargedKey = `billing:charged:${chargeName}`;

    // A previous run was charged for this and could not record it: record it now, charge nothing.
    const earlierCharge = await this.readChargedMarker(chargedKey);
    if (earlierCharge) {
      this.logger.warn(`Team ${teamId}: ${chargeName} was already charged (${earlierCharge}); recording it, not charging again`);
      return this.recordChargeOrAlert(sub, amountDue, earlierCharge, hasPendingUpgrade, chargedKey);
    }

    const pm = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId);
    if (!pm) {
      throw new BadRequestException(coded('PAYMENT_METHOD_MISSING', 'No payment method on file'));
    }

    let paymentIntent: any;
    try {
      paymentIntent = await this.stripe.createPaymentIntent({
        amount: amountDue,
        currency: 'usd',
        customerId: sub.stripeCustomerId,
        paymentMethodId: pm.id,
        metadata: {
          teamId: sub.teamId,
          subscriptionId: sub.id,
          type: hasPendingUpgrade ? 'pending_plan_charge' : 'recurring_charge',
        },
        // Per cycle and attempt: a re-run of the same attempt returns the first result instead of charging again.
        idempotencyKey: `${chargeName}-r${sub.retryCount}`,
      });
    } catch (err: any) {
      this.logger.error(`Payment failed for team ${teamId}: ${err.message}`);
      return this.handleFailedPayment(sub.id, sub.teamId, sub.retryCount, amountDue, {
        actionRequired: needsCardholderAction(err),
        eventKey: `${chargeName}-r${sub.retryCount}`,
      });
    }

    if (paymentIntent.status !== 'succeeded') {
      return this.handleFailedPayment(sub.id, sub.teamId, sub.retryCount, amountDue, {
        actionRequired: needsCardholderAction(undefined, paymentIntent.status),
        eventKey: `${chargeName}-r${sub.retryCount}`,
      });
    }

    // The money is taken. From here on nothing may count as a failed payment.
    await this.writeChargedMarker(chargedKey, paymentIntent.id);
    return this.recordChargeOrAlert(sub, amountDue, paymentIntent.id, hasPendingUpgrade, chargedKey);
  }

  /** Records a succeeded charge; a database error raises a critical alert and leaves the charge marker for the next run. */
  private async recordChargeOrAlert(
    sub: any,
    amountDue: number,
    paymentIntentId: string,
    hasPendingUpgrade: boolean,
    chargedKey: string,
  ): Promise<{ teamId: string; status: 'success' | 'failed'; message?: string }> {
    const teamId = sub.teamId;
    try {
      await this.recordSucceededCharge(sub, amountDue, paymentIntentId, hasPendingUpgrade);
    } catch (err: any) {
      this.logger.error(
        `Team ${teamId} was charged ${paymentIntentId} ($${(amountDue / 100).toFixed(2)}) but it could not be recorded: ${err.message}`,
      );
      await this.alerts?.raise({
        kind: `billing_charge_unrecorded:${sub.id}`,
        severity: 'critical',
        title: `A card charge for team ${teamId} succeeded but was not recorded`,
        detail: `Payment ${paymentIntentId} for $${(amountDue / 100).toFixed(2)} succeeded; the database write failed: ${err.message}. The next renewal run records it without charging again (Redis marker ${chargedKey}).`,
        metadata: { teamId, subscriptionId: sub.id, paymentIntentId, amountDue },
      });
      return { teamId, status: 'failed', message: `Charged (${paymentIntentId}) but not recorded: ${err.message}` };
    }
    await this.clearChargedMarker(chargedKey);
    this.logger.log(
      `${hasPendingUpgrade ? 'Pending plan' : 'Recurring'} charge succeeded for team ${teamId}. Amount: $${(amountDue / 100).toFixed(2)}`,
    );
    return { teamId, status: 'success' };
  }

  /**
   * The database half of a succeeded charge: the subscription first (its new
   * period is what stops the renewal job from charging again), then the invoice.
   * Safe to run twice for one payment: the invoice is looked up by payment id.
   */
  private async recordSucceededCharge(sub: any, amountDue: number, paymentIntentId: string, hasPendingUpgrade: boolean) {
    const now = new Date();
    const billingDay = sub.billingDayOfMonth || now.getDate();
    const nextBillingDate = nextBillingDateAfter(now, billingDay);

    await this.prisma.subscription.update({
      where: { id: sub.id },
      data: {
        ...(hasPendingUpgrade && sub.pendingPlanId
          ? { planId: sub.pendingPlanId, pendingPlanId: null, pendingAmountDue: null, billingDayOfMonth: billingDay }
          : {}),
        // Also for a retried renewal: it was PAST_DUE, and a PAST_DUE row is never renewed again.
        status: 'ACTIVE',
        currentPeriodStart: now,
        currentPeriodEnd: nextBillingDate,
        nextBillingDate,
        retryCount: 0,
        lastRetryDate: null,
        firstFailureAt: null,
      },
    });
    if (hasPendingUpgrade) {
      await this.prisma.team.update({
        where: { id: sub.teamId },
        data: { accountStatus: 'ACTIVE' },
      });
    }

    const recorded = await this.prisma.invoice.findUnique({ where: { stripeInvoiceId: paymentIntentId } });
    if (recorded) return;

    // Reuse an existing open/unpaid draft for this team instead of creating a
    // second record — otherwise the paid charge and the leftover draft both
    // show up and the user sees a phantom outstanding balance (duplicate invoice).
    const openInv = await this.prisma.invoice.findFirst({
      where: {
        teamId: sub.teamId,
        status: { in: ['open', 'unpaid'] },
        amountPaid: 0,
      },
      orderBy: { createdAt: 'desc' },
    });
    const paidInv = openInv
      ? await this.prisma.invoice.update({
          where: { id: openInv.id },
          data: {
            status: 'paid',
            amountPaid: amountDue,
            stripeInvoiceId: paymentIntentId,
            ...(hasPendingUpgrade ? {} : { periodStart: now, periodEnd: nextBillingDate }),
          },
        })
      : await this.prisma.invoice.create({
          data: {
            teamId: sub.teamId,
            stripeInvoiceId: paymentIntentId,
            amountDue,
            amountPaid: amountDue,
            currency: 'usd',
            status: 'paid',
            periodStart: now,
            periodEnd: nextBillingDate,
            retryCount: 0,
          },
        });
    this.recordQbSale(paidInv?.id);
  }

  private async readChargedMarker(key: string): Promise<string | null> {
    try {
      return (await this.redis.get(key)) ?? null;
    } catch (err: any) {
      // Redis down: the idempotency key and the period guard still stand.
      this.logger.warn(`Could not read charge marker ${key}: ${err?.message ?? err}`);
      return null;
    }
  }

  private async writeChargedMarker(key: string, paymentIntentId: string): Promise<void> {
    try {
      await this.redis.set(key, paymentIntentId, CHARGED_MARKER_TTL_SECONDS);
    } catch (err: any) {
      this.logger.warn(`Could not write charge marker ${key}: ${err?.message ?? err}`);
    }
  }

  private async clearChargedMarker(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch {
      // An orphan marker only ever records an already recorded payment again, which the invoice lookup absorbs.
    }
  }

  /**
   * Handle failed payment: increment retry; freeze is time-based (firstFailureAt + 3d) in freezeOverdueAccounts.
   */
  private async handleFailedPayment(
    subscriptionId: string,
    teamId: string,
    currentRetryCount: number,
    chargeAmountCents: number,
    notice: { actionRequired: boolean; eventKey: string } = { actionRequired: false, eventKey: '' },
  ): Promise<{ teamId: string; status: 'retry'; message: string }> {
    const newRetryCount = currentRetryCount + 1;

    const existing = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      select: { firstFailureAt: true, pendingPlanId: true, plan: { select: { priceMonthly: true } } },
    });
    const firstFailureAt = existing?.firstFailureAt ?? new Date();
    const firstUpgrade = !!existing?.pendingPlanId && (existing.plan?.priceMonthly ?? 1) <= 0;

    await this.prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        status: 'PAST_DUE',
        retryCount: newRetryCount,
        lastRetryDate: new Date(),
        firstFailureAt,
      },
    });

    // Do NOT create an invoice for a failed charge. A failed payment should
    // leave no invoice record at all — the invoice appears only once payment
    // succeeds. Clear any lingering local draft from this attempt. (Retry state
    // lives on the subscription: pendingPlanId/pendingAmountDue/firstFailureAt.)
    if (chargeAmountCents > 0) {
      await this.prisma.invoice.deleteMany({
        where: {
          teamId,
          status: { in: ['open', 'unpaid'] },
          amountPaid: 0,
          stripeInvoiceId: null,
        },
      });
    }

    this.logger.warn(
      `Payment failed for team ${teamId}. Retry count=${newRetryCount}/3 (${firstUpgrade ? 'the upgrade is dropped' : 'account freezes'} after 3 days if still unpaid)`,
    );

    await this.notifyPaymentFailed({
      teamId,
      eventKey: notice.eventKey || `${subscriptionId}-r${newRetryCount}-${firstFailureAt.getTime()}`,
      amountCents: chargeAmountCents,
      currency: 'usd',
      actionRequired: notice.actionRequired,
      freezeAt: new Date(firstFailureAt.getTime() + 3 * 24 * 60 * 60 * 1000),
      firstUpgrade,
    });

    return {
      teamId,
      status: 'retry',
      message: `Payment failed. Retry ${newRetryCount}/3`,
    };
  }

  // ── Billing mail to the organization's owners ──────────────────────────────
  // One mail per failure event (a Redis claim), and a mail problem never
  // reaches the billing path that triggered it.

  private async claimBillingMail(key: string): Promise<boolean> {
    try {
      return (await this.redis.getClient().set(key, '1', 'EX', BILLING_MAIL_TTL_SECONDS, 'NX')) === 'OK';
    } catch (err: any) {
      // The event itself happens once; without Redis the mail still goes out.
      this.logger.warn(`Billing mail de-duplication unavailable: ${err?.message ?? err}`);
      return true;
    }
  }

  private async billingMailContext(teamId: string): Promise<{ owners: string[]; teamName: string; planName: string }> {
    const [members, sub] = await Promise.all([
      this.prisma.teamMember.findMany({
        where: { teamId, role: 'OWNER' },
        select: { user: { select: { email: true } } },
      }),
      this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true, team: true } }),
    ]);
    const owners = new Set<string>();
    for (const m of members) {
      const email = m.user?.email?.trim();
      if (email) owners.add(email.toLowerCase());
    }
    return {
      owners: [...owners],
      teamName: (sub as any)?.team?.name ?? 'Your organization',
      planName: (sub as any)?.plan?.displayName ?? (sub as any)?.plan?.name ?? 'paid',
    };
  }

  private async notifyPaymentFailed(input: {
    /** The first upgrade of an organization on Free: it is dropped when unpaid, nothing freezes. */
    firstUpgrade?: boolean;
    teamId: string;
    eventKey: string;
    amountCents: number;
    currency: string;
    actionRequired: boolean;
    freezeAt?: Date;
  }): Promise<void> {
    try {
      if (!(await this.claimBillingMail(`billing:mail:payment_failed:${input.teamId}:${input.eventKey}`))) return;
      const ctx = await this.billingMailContext(input.teamId);
      for (const to of ctx.owners) {
        await this.email
          .sendPaymentFailed(to, {
            teamName: ctx.teamName,
            planName: ctx.planName,
            amount: `${(input.amountCents / 100).toFixed(2)} ${input.currency.toUpperCase()}`,
            actionRequired: input.actionRequired,
            firstUpgrade: input.firstUpgrade,
            freezeOn: input.freezeAt && input.freezeAt.getTime() > Date.now() ? input.freezeAt.toISOString().slice(0, 10) : undefined,
          })
          .catch((err: any) => this.logger.warn(`Payment failed mail to ${to} failed: ${err?.message ?? err}`));
      }
    } catch (err: any) {
      this.logger.warn(`Payment failed mail for team ${input.teamId} not sent: ${err?.message ?? err}`);
    }
  }

  private async notifyAccountFrozen(teamId: string, eventKey: string): Promise<void> {
    try {
      if (!(await this.claimBillingMail(`billing:mail:account_frozen:${teamId}:${eventKey}`))) return;
      const ctx = await this.billingMailContext(teamId);
      for (const to of ctx.owners) {
        await this.email
          .sendAccountFrozen(to, { teamName: ctx.teamName, planName: ctx.planName })
          .catch((err: any) => this.logger.warn(`Account frozen mail to ${to} failed: ${err?.message ?? err}`));
      }
    } catch (err: any) {
      this.logger.warn(`Account frozen mail for team ${teamId} not sent: ${err?.message ?? err}`);
    }
  }

  /**
   * Pay what the team owes with its card (called from UI): the invoice named by
   * `invoiceId`, or without one the oldest outstanding invoice, else the failed
   * renewal or upgrade of a prepaid subscription. Nothing owed: refused, nothing
   * is charged.
   */
  async retryPayment(
    teamId: string,
    userId: string,
    newPaymentMethodId?: string,
    invoiceId?: string,
  ): Promise<{ message: string; success: boolean }> {
    return this.withBillingChangeLock(teamId, () =>
      this.retryPaymentLocked(teamId, userId, newPaymentMethodId, invoiceId),
    );
  }

  private async retryPaymentLocked(
    teamId: string,
    userId: string,
    newPaymentMethodId?: string,
    invoiceId?: string,
  ): Promise<{ message: string; success: boolean }> {
    await this.assertTeamOwner(teamId, userId);
    if (invoiceId !== undefined && invoiceId !== null && (typeof invoiceId !== 'string' || !invoiceId.trim())) {
      throw new BadRequestException('invoiceId must be an invoice id');
    }

    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      include: { plan: true },
    });

    if (!sub) {
      throw new NotFoundException(coded('SUBSCRIPTION_NOT_FOUND', 'No subscription found'));
    }

    if (!sub.stripeCustomerId) {
      throw new BadRequestException(coded('BILLING_CUSTOMER_MISSING', 'No Stripe customer'));
    }

    // What is owed decides what is charged, before anything else changes.
    let invoice: any = null;
    if (invoiceId) {
      invoice = await this.prisma.invoice.findUnique({ where: { id: invoiceId } });
      const err = this.payableInvoiceError(invoice, teamId, { card: true });
      if (err) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', code: 'invoice_not_payable', message: err.message, details: { reason: err.reason } });
    } else {
      const owed = await this.outstandingBalance(teamId, sub);
      if (owed.invoices.length > 0) {
        invoice = await this.prisma.invoice.findUnique({ where: { id: owed.invoices[0].id } });
        if (this.payableInvoiceError(invoice, teamId, { card: true })) invoice = null;
      }
      // A processor subscription's debt is its processor invoice; a prepaid one's is the failed renewal or upgrade.
      const subscriptionDebt = !sub.stripeSubscriptionId && (owed.pendingUpgrade > 0 || owed.renewal > 0);
      if (!invoice && !subscriptionDebt) {
        throw new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          code: 'nothing_owed',
          message: 'Nothing is outstanding on this account, so nothing was charged.',
        });
      }
    }

    // Update payment method if provided
    if (newPaymentMethodId) {
      // Reject non-credit cards
      const newPm = await this.stripe.retrievePaymentMethod(newPaymentMethodId);
      if (newPm.card?.funding !== 'credit') {
        throw new BadRequestException(
          coded('CREDIT_CARD_REQUIRED', 'Only credit cards are accepted. Please use a credit card to continue.'),
        );
      }
      await this.stripe.attachPaymentMethod(sub.stripeCustomerId, newPaymentMethodId);
      await this.stripe.setDefaultPaymentMethod(sub.stripeCustomerId, newPaymentMethodId);
      this.logger.log(`Payment method updated for team ${teamId}`);
    }

    const pm = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId);
    if (!pm) {
      throw new BadRequestException(coded('PAYMENT_METHOD_REQUIRED', 'No payment method on file. Please add a card first.'));
    }
    if (invoice) return this.payInvoiceWithCard(teamId, sub, invoice, pm);
    await this.refuseCardWhilePayfyioPays([this.payfyioDebtOrderId(sub)]);

    const hasPendingUpgrade =
      sub.pendingPlanId != null &&
      sub.pendingAmountDue != null &&
      sub.pendingAmountDue > 0;
    const amountDue = hasPendingUpgrade
      ? sub.pendingAmountDue!
      : this.withStudentDiscount(sub.plan.priceMonthly, sub.studentDiscountPercent);

    try {
      // Named by the debt: the failed upgrade's episode, or the period the missed renewal follows.
      const debt = hasPendingUpgrade
        ? `pend:${sub.pendingPlanId}:${this.periodStamp(sub.firstFailureAt)}`
        : `renewal:${this.periodStamp(sub.currentPeriodStart)}`;
      const paymentIntent = await this.chargeCardOnce(`retry:${teamId}:${sub.id}:${debt}`, {
        amount: amountDue,
        currency: 'usd',
        customerId: sub.stripeCustomerId,
        paymentMethodId: pm.id,
        metadata: {
          teamId,
          subscriptionId: sub.id,
          type: hasPendingUpgrade ? 'pending_plan_retry' : 'retry_payment',
        },
      });

      if (paymentIntent.status === 'succeeded') {
        const now = new Date();
        const nextBillingDate = nextBillingDateAfter(now, sub.billingDayOfMonth || now.getDate());

        await this.prisma.team.update({
          where: { id: teamId },
          data: { accountStatus: 'ACTIVE' },
        });

        if (hasPendingUpgrade && sub.pendingPlanId) {
          const openInv = await this.prisma.invoice.findFirst({
            where: {
              teamId,
              status: { in: ['open', 'unpaid'] },
              amountPaid: 0,
            },
            orderBy: { createdAt: 'desc' },
          });
          const retryInv = openInv
            ? await this.prisma.invoice.update({
                where: { id: openInv.id },
                data: { status: 'paid', amountPaid: amountDue, stripeInvoiceId: paymentIntent.id },
              })
            : await this.prisma.invoice.create({
                data: {
                  teamId,
                  stripeInvoiceId: paymentIntent.id,
                  amountDue,
                  amountPaid: amountDue,
                  currency: 'usd',
                  status: 'paid',
                  periodStart: now,
                  periodEnd: nextBillingDate,
                  retryCount: 0,
                },
              });
          this.recordQbSale(retryInv.id);

          await this.prisma.subscription.update({
            where: { id: sub.id },
            data: {
              planId: sub.pendingPlanId,
              pendingPlanId: null,
              pendingAmountDue: null,
              status: 'ACTIVE',
              currentPeriodStart: now,
              currentPeriodEnd: nextBillingDate,
              nextBillingDate,
              billingDayOfMonth: sub.billingDayOfMonth || now.getDate(),
              retryCount: 0,
              lastRetryDate: null,
              firstFailureAt: null,
            },
          });
        } else {
          await this.prisma.subscription.update({
            where: { id: sub.id },
            data: {
              status: 'ACTIVE',
              currentPeriodStart: now,
              currentPeriodEnd: nextBillingDate,
              nextBillingDate,
              retryCount: 0,
              lastRetryDate: null,
              firstFailureAt: null,
            },
          });

          const retryInv2 = await this.prisma.invoice.create({
            data: {
              teamId,
              stripeInvoiceId: paymentIntent.id,
              amountDue,
              amountPaid: amountDue,
              currency: 'usd',
              status: 'paid',
              periodStart: now,
              periodEnd: nextBillingDate,
              retryCount: 0,
            },
          });
          this.recordQbSale(retryInv2.id);
        }

        this.logger.log(`Retry payment succeeded for team ${teamId}. Account unfrozen.`);

        return { message: 'Payment successful. Your account is now active.', success: true };
      } else {
        throw new BadRequestException(coded('PAYMENT_FAILED_REASON', `Payment failed: ${paymentIntent.status}`, { reason: paymentIntent.status, status: outcomeOfStatus(paymentIntent.status) }));
      }
    } catch (err: any) {
      this.logger.error(`Retry payment failed for team ${teamId}: ${err.message}`);
      throw new BadRequestException(coded('PAYMENT_FAILED_REASON', `Payment failed: ${err.message}`, { reason: err.message, status: chargeOutcome(err) }));
    }
  }

  private static readonly UNPAID = ['open', 'unpaid', 'payment_failed'];

  /**
   * The invoice must be the team's, still unpaid, and collectable here. A Stripe-hosted
   * invoice is collectable only by card (`card`), which pays it on the processor itself.
   */
  private payableInvoiceError(inv: any, teamId: string, opts: { card?: boolean } = {}): { reason: string; message: string } | null {
    if (!inv || inv.teamId !== teamId) return { reason: 'not_found', message: 'Invoice not found for this team' };
    if (!BillingService.UNPAID.includes((inv.status || '').toLowerCase())) return { reason: 'status', message: 'Invoice is not payable' };
    if (inv.amountDue - inv.amountPaid <= 0) return { reason: 'nothing_outstanding', message: 'Invoice has nothing outstanding' };
    // shortcut: a Stripe invoice (in_...) is re-synced from Stripe and would undo a PayPal payment; allow when Stripe invoices stop being synced.
    if (!opts.card && inv.stripeInvoiceId?.startsWith('in_')) {
      return { reason: 'stripe', message: 'This invoice is collected through Stripe and cannot be paid with another method' };
    }
    return null;
  }

  /**
   * Pays one unpaid invoice with the team's card, exactly its outstanding amount.
   * A processor-hosted invoice (in_...) is paid on the processor, never with a
   * second charge beside it. Any other invoice is charged under a key named by
   * team and invoice, so a repeated click or a retry after a timeout returns the
   * first charge; once paid, the invoice is no longer payable and nothing is
   * charged again. The invoice is marked paid only after the charge succeeded.
   */
  private async payInvoiceWithCard(
    teamId: string,
    sub: any,
    inv: any,
    pm: { id: string },
  ): Promise<{ message: string; success: boolean }> {
    const amount = inv.amountDue - inv.amountPaid;
    // The invoice's own order, and the failed renewal or upgrade: settling the invoice ends that
    // failure episode, so a Payfyio payment in flight for it would no longer match anything owed.
    await this.refuseCardWhilePayfyioPays([inv.id, this.payfyioDebtOrderId(sub)]);
    let reference: string | null = inv.stripeInvoiceId ?? null;
    try {
      if (inv.stripeInvoiceId?.startsWith('in_')) {
        const paid = await this.stripe.payInvoice(inv.stripeInvoiceId, pm.id);
        if (paid.status !== 'paid') throw new ChargeNotCompleted(paid.status || 'not paid');
      } else {
        const pi = await this.chargeCardOnce(`invoice:${teamId}:${inv.id}`, {
          amount,
          currency: inv.currency || 'usd',
          customerId: sub.stripeCustomerId,
          paymentMethodId: pm.id,
          metadata: { teamId, invoiceId: inv.id, type: 'invoice_payment' },
        });
        if (pi.status !== 'succeeded') throw new ChargeNotCompleted(pi.status);
        reference = reference || pi.id;
      }
    } catch (err: any) {
      this.logger.error(`Invoice payment failed for team ${teamId}, invoice ${inv.id}: ${err.message}`);
      throw new BadRequestException(coded('PAYMENT_FAILED_REASON', `Payment failed: ${err.message}`, { reason: err.message, status: chargeOutcome(err) }));
    }

    const settled = await this.settleInvoicePaidExternally(inv, inv.stripeInvoiceId ? {} : { stripeInvoiceId: reference! });
    if (!settled) {
      // Another route (a Payfyio webhook) settled it while the card was charged: money taken twice.
      this.logger.error(`Invoice ${inv.id} of team ${teamId} was paid by card (${reference}) after another route settled it`);
      await this.alerts?.raise({
        kind: `billing_double_paid:${inv.id}`,
        severity: 'critical',
        title: `Invoice ${inv.id} of team ${teamId} may have been paid twice`,
        detail: `The card payment ${reference} succeeded after the invoice had been settled by another route. Check it and refund one payment.`,
        metadata: { teamId, invoiceId: inv.id, reference, amount },
      });
      return { message: 'This invoice is already paid.', success: true };
    }
    this.logger.log(`Invoice ${inv.id} paid by card for team ${teamId}`);
    return { message: 'Payment successful.', success: true };
  }

  /**
   * Marks an invoice paid outside the card flow (PayPal, Payfyio) and, as a
   * successful card retry does, lifts the freeze and clears the failure
   * counters. All writes share one transaction, so a retry after a partial
   * failure completes the whole job. Returns false when the invoice was no
   * longer unpaid (another request settled it); nothing is written then.
   */
  private async settleInvoicePaidExternally(
    inv: { id: string; teamId: string; amountDue: number },
    extra: { stripeInvoiceId?: string } = {},
  ): Promise<boolean> {
    const settled = await this.prisma.$transaction(async (tx) => {
      const r = await tx.invoice.updateMany({
        where: { id: inv.id, status: { in: BillingService.UNPAID } },
        data: { status: 'paid', amountPaid: inv.amountDue, ...extra },
      });
      if (r.count === 0) return false;
      await tx.team.updateMany({ where: { id: inv.teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });
      await tx.subscription.updateMany({
        where: { teamId: inv.teamId, OR: [{ status: 'PAST_DUE' }, { firstFailureAt: { not: null } }] },
        data: { status: 'ACTIVE', retryCount: 0, lastRetryDate: null, firstFailureAt: null },
      });
      return true;
    });
    if (settled) this.recordQbSale(inv.id);
    return settled;
  }

  async createPayPalOrder(teamId: string, userId: string, invoiceId: string) {
    await this.assertTeamOwner(teamId, userId);
    if (!this.paypal.isEnabled()) throw new BadRequestException(coded('PAYPAL_NOT_AVAILABLE', 'PayPal is not available'));
    const inv = await this.prisma.invoice.findUnique({ where: { id: invoiceId } });
    const err = this.payableInvoiceError(inv, teamId);
    if (err) throw new BadRequestException(coded('INVOICE_NOT_PAYABLE', err.message, { reason: err.reason }));
    const base = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
    try {
      return await this.paypal.createOrder({
        invoiceId: inv!.id,
        amountCents: inv!.amountDue - inv!.amountPaid,
        currency: inv!.currency,
        returnUrl: `${base}/dashboard/billing?paypal=return`,
        cancelUrl: `${base}/dashboard/billing?paypal=cancel`,
      });
    } catch (e: any) {
      this.logger.error(`PayPal order failed for invoice ${invoiceId}: ${e.message}`);
      throw new BadRequestException(coded('PAYPAL_START_FAILED', 'Could not start the PayPal payment. Please try again.'));
    }
  }

  /** Verify the approved order against the invoice, capture it, then settle the invoice (idempotent). */
  async capturePayPalOrder(teamId: string, userId: string, orderId: string): Promise<{ message: string; success: boolean }> {
    await this.assertTeamOwner(teamId, userId);
    if (!this.paypal.isEnabled()) throw new BadRequestException(coded('PAYPAL_NOT_AVAILABLE', 'PayPal is not available'));
    let order;
    try {
      order = await this.paypal.getOrder(orderId);
    } catch {
      throw new BadRequestException(coded('PAYPAL_ORDER_NOT_FOUND', 'PayPal order not found'));
    }
    const unit = order.purchase_units?.[0];
    const inv = unit?.custom_id ? await this.prisma.invoice.findUnique({ where: { id: unit.custom_id } }) : null;
    if (!inv || inv.teamId !== teamId) throw new BadRequestException(coded('PAYPAL_ORDER_OTHER_TEAM', 'This PayPal order does not belong to this team'));
    if (inv.status === 'paid') return { message: 'Invoice already paid', success: true };

    const err = this.payableInvoiceError(inv, teamId);
    if (err) throw new BadRequestException(coded('INVOICE_NOT_PAYABLE', err.message, { reason: err.reason }));
    const outstanding = inv.amountDue - inv.amountPaid;
    if (
      unit?.amount?.value !== PayPalService.formatAmount(outstanding) ||
      (unit?.amount?.currency_code || '').toUpperCase() !== inv.currency.toUpperCase()
    ) {
      throw new BadRequestException(coded('PAYPAL_AMOUNT_CHANGED', 'The invoice amount changed since the PayPal order was created. Please pay again.'));
    }

    let status = order.status;
    if (status === 'APPROVED') {
      try {
        status = (await this.paypal.captureOrder(orderId)).status;
      } catch (e: any) {
        this.logger.error(`PayPal capture failed for order ${orderId}: ${e.message}`);
        throw new BadRequestException(coded('PAYPAL_FAILED', 'PayPal could not complete the payment'));
      }
    }
    // COMPLETED before our capture = an earlier attempt captured it and then failed to settle; settle now.
    if (status !== 'COMPLETED') throw new BadRequestException(coded('PAYPAL_NOT_COMPLETED', `PayPal payment not completed (${status})`, { status }));

    if (!(await this.settleInvoicePaidExternally(inv))) return { message: 'Invoice already paid', success: true };
    this.logger.log(`Invoice ${inv.id} paid with PayPal for team ${teamId}`);
    return { message: 'Payment successful', success: true };
  }

  // ── Payfyio (hosted checkout, settled by webhook only) ─────────────────────

  /** Redis marker per order: a Payfyio checkout was opened for it; card paths covering that order look before charging. */
  private static payfyioMarkerKey(orderId: string) {
    return `payfyio:open:${orderId}`;
  }
  private static readonly PAYFYIO_MARKER_TTL_SECONDS = 30 * 24 * 60 * 60;
  /** A checkout session lives 15 minutes; the cron leaves the team alone while it may still be paid. */
  private static readonly PAYFYIO_SESSION_MS = 15 * 60 * 1000;
  private static readonly PAYFYIO_GUARD_REDIS_MS = 500;
  private static readonly PAYFYIO_GUARD_API_MS = 3000;

  private get payfyioReturnUrl(): string {
    const base = (process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
    return `${base}/dashboard/billing?payfyio=return`;
  }

  private requirePayfyio(): PayfyioService {
    if (!this.payfyio?.isEnabled()) throw new BadRequestException(coded('PAYFYIO_NOT_AVAILABLE', 'Payfyio is not available'));
    return this.payfyio;
  }

  /**
   * Called by the card paths before they charge, with the order ids that charge would
   * cover (the subscription's current debt, and for the move to Free the invoices it
   * pays). Only an order with a marker is asked about. Returns:
   * - 'paid_or_pending': a Payfyio payment for one of those orders is taken or in flight;
   * - 'session_open': a checkout for one of them is younger than 15 minutes and not paid yet;
   * - null: nothing known; the card path goes on exactly as without Payfyio.
   * Payfyio disabled, no order, no marker, Redis or Payfyio unreachable: null.
   */
  private async payfyioHold(orderIds: Array<string | null | undefined>): Promise<'paid_or_pending' | 'session_open' | null> {
    if (!this.payfyio?.isEnabled()) return null;
    let open = false;
    for (const orderId of orderIds) {
      if (!orderId) continue;
      try {
        const raw = await Promise.race([
          this.redis.getClient().get(BillingService.payfyioMarkerKey(orderId)),
          new Promise<null>((_, reject) => setTimeout(() => reject(new Error('timeout')), BillingService.PAYFYIO_GUARD_REDIS_MS).unref?.()),
        ]);
        if (!raw) continue;
        const marker = JSON.parse(raw) as { at?: number };
        const payments = await this.payfyio.listPayments(orderId, BillingService.PAYFYIO_GUARD_API_MS);
        if (payments.some((p) => PAYFYIO_BLOCKING_STATUSES.includes((p.status || '').toLowerCase()))) return 'paid_or_pending';
        const young = typeof marker?.at === 'number' && Date.now() - marker.at < BillingService.PAYFYIO_SESSION_MS;
        if (young && payments.every((p) => (p.status || '').toLowerCase() === 'initiated')) open = true;
      } catch (e: any) {
        this.logger.warn(`Payfyio check skipped for order ${orderId}: ${e.message}`);
      }
    }
    return open ? 'session_open' : null;
  }

  /** The Payfyio order id of the subscription's current failed renewal or upgrade, if any. */
  private payfyioDebtOrderId(sub: any): string | null {
    if (!this.payfyio?.isEnabled()) return null;
    return this.payfyioDebtOf(sub)?.orderId ?? null;
  }

  /** User-initiated card charges are refused while a Payfyio payment for an order they would cover is taken or in flight. */
  private async refuseCardWhilePayfyioPays(orderIds: Array<string | null | undefined>) {
    if ((await this.payfyioHold(orderIds)) === 'paid_or_pending') {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: 'payfyio_payment_pending',
        message:
          'A Payfyio payment for your balance is complete or still being processed. Wait a few minutes and refresh the page before paying again.',
      });
    }
  }

  /** Refuse a second checkout while a payment for the same order is taken or in flight. */
  private async startPayfyioSession(orderId: string, amountCents: number, currency: string) {
    const payfyio = this.requirePayfyio();
    let payments;
    try {
      payments = await payfyio.listPayments(orderId);
    } catch (e: any) {
      this.logger.error(`Payfyio payment lookup failed for order ${orderId}: ${e.message}`);
      throw new BadRequestException(coded('PAYFYIO_START_FAILED', 'Could not start the Payfyio payment. Please try again.'));
    }
    if (payments.some((p) => PAYFYIO_BLOCKING_STATUSES.includes((p.status || '').toLowerCase()))) {
      throw new BadRequestException(
        coded('PAYFYIO_PAYMENT_IN_PROGRESS', 'A Payfyio payment for this balance is already complete or in progress. Wait a few minutes and refresh the page.'),
      );
    }
    let sessionToken: string;
    try {
      ({ sessionToken } = await payfyio.createSessionToken({ amountCents, currency, orderId, returnUrl: this.payfyioReturnUrl }));
    } catch (e: any) {
      this.logger.error(`Payfyio session failed for order ${orderId}: ${e.message}`);
      throw new BadRequestException(coded('PAYFYIO_START_FAILED', 'Could not start the Payfyio payment. Please try again.'));
    }
    try {
      await this.redis
        .getClient()
        .set(
          BillingService.payfyioMarkerKey(orderId),
          JSON.stringify({ at: Date.now() }),
          'EX',
          BillingService.PAYFYIO_MARKER_TTL_SECONDS,
        );
    } catch (e: any) {
      // Without the marker the card paths cannot see this checkout; the webhook still alerts on a double payment.
      this.logger.warn(`Payfyio marker not stored for order ${orderId}: ${e.message}`);
    }
    return { sessionToken, publicId: payfyio.publicId };
  }

  async createPayfyioInvoiceSession(teamId: string, userId: string, invoiceId: string) {
    await this.assertTeamOwner(teamId, userId);
    this.requirePayfyio();
    const inv = await this.prisma.invoice.findUnique({ where: { id: invoiceId } });
    const err = this.payableInvoiceError(inv, teamId);
    if (err) throw new BadRequestException(coded('INVOICE_NOT_PAYABLE', err.message, { reason: err.reason }));
    return this.startPayfyioSession(inv!.id, inv!.amountDue - inv!.amountPaid, inv!.currency);
  }

  /**
   * The debt a failed renewal or failed upgrade leaves on the subscription (no invoice row
   * exists for it), computed as outstandingBalance does. One order id per failure episode:
   * renewal `r:<sub>:<yyyymmdd>`, upgrade `u:<sub>:<hash of plan and amount>:<yyyymmdd>`.
   * Processor subscriptions are excluded, and an episode without firstFailureAt has no id.
   */
  private payfyioDebtOf(
    sub: any,
  ): { kind: 'renewal' | 'upgrade'; amountCents: number; currency: string; orderId: string } | null {
    if (!sub || sub.stripeSubscriptionId || !sub.firstFailureAt) return null;
    const day = new Date(sub.firstFailureAt).toISOString().slice(0, 10).replace(/-/g, '');
    const pendingUpgrade: number = sub.pendingPlanId && (sub.pendingAmountDue ?? 0) > 0 ? sub.pendingAmountDue : 0;
    if (pendingUpgrade) {
      const h = createHash('sha256').update(`${sub.pendingPlanId}:${sub.pendingAmountDue}`).digest('hex').slice(0, 8);
      return { kind: 'upgrade', amountCents: pendingUpgrade, currency: 'usd', orderId: `u:${sub.id}:${h}:${day}` };
    }
    const renewal =
      sub.status === 'PAST_DUE' && (sub.plan?.priceMonthly ?? 0) > 0
        ? this.withStudentDiscount(sub.plan.priceMonthly, sub.studentDiscountPercent)
        : 0;
    if (renewal > 0) return { kind: 'renewal', amountCents: renewal, currency: 'usd', orderId: `r:${sub.id}:${day}` };
    return null;
  }

  async getPayfyioDebt(
    teamId: string,
    userId: string,
  ): Promise<{ payable: boolean; kind?: 'renewal' | 'upgrade'; amountCents?: number; currency?: string }> {
    await this.assertTeamOwner(teamId, userId);
    if (!this.payfyio?.isEnabled()) return { payable: false };
    const sub = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
    const debt = this.payfyioDebtOf(sub);
    return debt ? { payable: true, kind: debt.kind, amountCents: debt.amountCents, currency: debt.currency } : { payable: false };
  }

  async createPayfyioDebtSession(teamId: string, userId: string) {
    await this.assertTeamOwner(teamId, userId);
    this.requirePayfyio();
    const sub = await this.prisma.subscription.findUnique({ where: { teamId }, include: { plan: true } });
    const debt = this.payfyioDebtOf(sub);
    if (!debt) throw new BadRequestException(coded('PAYFYIO_NOTHING_TO_PAY', 'There is no failed renewal or upgrade payment to pay with Payfyio'));
    return this.startPayfyioSession(debt.orderId, debt.amountCents, debt.currency);
  }

  /** "25.00" (major units) -> 2500; null when it is not a plain amount. */
  private static payfyioCents(amount: unknown): number | null {
    if (typeof amount !== 'string' || !/^\d+(\.\d{1,2})?$/.test(amount.trim())) return null;
    return Math.round(Number(amount.trim()) * 100);
  }

  /** Money was (or may have been) taken that this system did not apply, or was refunded: tell the operators. */
  private async alertPayfyio(paymentId: string | undefined, title: string, data: PayfyioWebhookEvent['data'], kindPrefix = 'payfyio') {
    // raise() swallows its own errors, so the facts are logged as well.
    this.logger.error(
      `Payfyio alert: ${title} (payment ${paymentId ?? 'unknown'}, order ${data?.orderId ?? 'unknown'}, amount ${data?.amount ?? '?'} ${data?.currency ?? ''})`,
    );
    // kind is VarChar(60) and deduped per hour: one kind per payment.
    const digest = createHash('sha256').update(paymentId ?? JSON.stringify(data ?? {})).digest('hex').slice(0, 16);
    await this.alerts?.raise({
      kind: `${kindPrefix}:${digest}`,
      severity: 'critical',
      title,
      detail: 'Check this payment in the Payfyio dashboard; it may need a refund or a manual settlement.',
      metadata: { provider: 'payfyio', paymentId, orderId: data?.orderId, amount: data?.amount, currency: data?.currency },
    });
  }

  /**
   * Applies a verified Payfyio webhook event. Throws only for failures worth a
   * redelivery (database errors); every other outcome is final.
   */
  async handlePayfyioEvent(event: PayfyioWebhookEvent): Promise<string> {
    const data = event.data ?? {};
    const outcome = await this.applyPayfyioEvent(event.type, data);
    // A handled payment releases the card paths that cover its order; an alerted-but-
    // unapplied one is for the operators, not a reason to block the card. A failed or
    // canceled attempt keeps the marker: it does not block, and the customer may retry
    // in the same checkout.
    if (data.orderId && event.type === 'payment.succeeded') {
      await this.forgetPayfyioMarker(data.orderId);
    }
    return outcome;
  }

  /**
   * A correctly signed delivery refused only because its timestamp is too old: the
   * payment it reports would otherwise never be applied, so the operators are told.
   */
  async alertStalePayfyioWebhook(event: PayfyioWebhookEvent): Promise<void> {
    await this.alertPayfyio(
      event.data?.paymentId ?? event.id,
      `Payfyio webhook ${event.type} refused: signed timestamp older than 5 minutes`,
      event.data,
      'payfyio:stale',
    );
  }

  private async applyPayfyioEvent(type: string, data: NonNullable<PayfyioWebhookEvent['data']>): Promise<string> {
    switch (type) {
      case 'payment.succeeded':
        return this.handlePayfyioPaymentSucceeded(data);
      case 'payment.failed':
        this.logger.warn(`Payfyio payment ${data.paymentId} failed for order ${data.orderId}`);
        return 'logged';
      case 'refund.completed':
        await this.alertPayfyio(data.paymentId, `Payfyio refund completed for order ${data.orderId}`, data);
        return 'alerted';
      case 'payment.canceled':
        await this.alertPayfyio(data.paymentId, `Payfyio payment canceled for order ${data.orderId}`, data);
        return 'alerted';
      default:
        this.logger.debug(`Unhandled Payfyio event: ${type}`);
        return 'ignored';
    }
  }

  private async payfyioApplied(marker: string): Promise<boolean> {
    return !!(await this.prisma.invoice.findUnique({ where: { stripeInvoiceId: marker }, select: { id: true } }));
  }

  private async forgetPayfyioMarker(orderId: string) {
    await this.redis.del(BillingService.payfyioMarkerKey(orderId)).catch(() => undefined);
  }

  private async handlePayfyioPaymentSucceeded(data: NonNullable<PayfyioWebhookEvent['data']>): Promise<string> {
    const { paymentId, orderId } = data;
    if (!paymentId || !orderId) {
      await this.alertPayfyio(paymentId, 'Payfyio payment without a payment or order id', data);
      return 'alerted';
    }
    const marker = `payfyio_${paymentId}`;
    const cents = BillingService.payfyioCents(data.amount);
    const currency = (data.currency || '').toUpperCase();

    if (/^[ru]:/.test(orderId)) return this.settlePayfyioDebt(orderId, marker, cents, currency, data);

    const inv = await this.prisma.invoice.findUnique({ where: { id: orderId } });
    if (!inv) {
      await this.alertPayfyio(paymentId, `Payfyio payment for unknown order ${orderId}`, data);
      return 'alerted';
    }
    // The same payment delivered again after it settled this invoice.
    if (inv.stripeInvoiceId === marker) return 'duplicate';
    const err = this.payableInvoiceError(inv, inv.teamId);
    if (err) {
      await this.alertPayfyio(paymentId, `Payfyio payment for invoice ${inv.id} not applied: ${err.message}`, data);
      return 'alerted';
    }
    if (cents !== inv.amountDue - inv.amountPaid || currency !== inv.currency.toUpperCase()) {
      await this.alertPayfyio(paymentId, `Payfyio payment for invoice ${inv.id} does not match the amount due`, data);
      return 'alerted';
    }
    // The marker only fills an empty column; an existing reference is kept.
    const settled = await this.settleInvoicePaidExternally(inv, inv.stripeInvoiceId ? {} : { stripeInvoiceId: marker });
    if (!settled) {
      if (await this.payfyioApplied(marker)) return 'duplicate';
      await this.alertPayfyio(paymentId, `Invoice ${inv.id} was paid by another route before the Payfyio payment`, data);
      return 'alerted';
    }
    this.logger.log(`Invoice ${inv.id} paid with Payfyio for team ${inv.teamId}`);
    return 'settled';
  }

  /** A failed renewal or upgrade paid with Payfyio: applied only if the debt is still the one the checkout was opened for. */
  private async settlePayfyioDebt(
    orderId: string,
    marker: string,
    cents: number | null,
    currency: string,
    data: NonNullable<PayfyioWebhookEvent['data']>,
  ): Promise<string> {
    const subId = orderId.split(':')[1] || '';
    const sub: any = subId
      ? await this.prisma.subscription.findUnique({ where: { id: subId }, include: { plan: true } })
      : null;
    const debt = this.payfyioDebtOf(sub);
    if (!debt || debt.orderId !== orderId || cents !== debt.amountCents || currency !== debt.currency.toUpperCase()) {
      if (await this.payfyioApplied(marker)) return 'duplicate';
      await this.alertPayfyio(data.paymentId, `Payfyio payment for ${orderId} does not match what is owed now`, data);
      return 'alerted';
    }

    const now = new Date();
    const nextBillingDate = nextBillingDateAfter(now, sub.billingDayOfMonth || now.getDate());
    // As retryPayment's success paths, except lastRetryDate: set to now so the
    // renewal job cannot also charge the card on the same day.
    const common = {
      status: 'ACTIVE' as const,
      currentPeriodStart: now,
      currentPeriodEnd: nextBillingDate,
      nextBillingDate,
      retryCount: 0,
      lastRetryDate: now,
      firstFailureAt: null,
    };
    const guard =
      debt.kind === 'upgrade'
        ? { id: sub.id, firstFailureAt: sub.firstFailureAt, pendingPlanId: sub.pendingPlanId, pendingAmountDue: sub.pendingAmountDue }
        : { id: sub.id, firstFailureAt: sub.firstFailureAt, pendingPlanId: null };
    const update =
      debt.kind === 'upgrade'
        ? {
            ...common,
            planId: sub.pendingPlanId,
            pendingPlanId: null,
            pendingAmountDue: null,
            billingDayOfMonth: sub.billingDayOfMonth || now.getDate(),
          }
        : common;

    const invoiceId = await this.prisma.$transaction(async (tx) => {
      // Guarded on the exact failure episode: a card payment or a second delivery
      // in between finds it changed and writes nothing.
      const r = await tx.subscription.updateMany({ where: guard, data: update });
      if (r.count === 0) return null;
      const inv = await tx.invoice.create({
        data: {
          teamId: sub.teamId,
          stripeInvoiceId: marker,
          amountDue: debt.amountCents,
          amountPaid: debt.amountCents,
          currency: debt.currency,
          status: 'paid',
          periodStart: now,
          periodEnd: nextBillingDate,
          retryCount: 0,
        },
      });
      await tx.team.updateMany({ where: { id: sub.teamId, accountStatus: 'FROZEN' }, data: { accountStatus: 'ACTIVE' } });
      return inv.id;
    });
    if (!invoiceId) {
      if (await this.payfyioApplied(marker)) return 'duplicate';
      await this.alertPayfyio(data.paymentId, `${orderId} was settled by another route before the Payfyio payment`, data);
      return 'alerted';
    }
    this.recordQbSale(invoiceId);
    this.logger.log(`Failed ${debt.kind} paid with Payfyio for team ${sub.teamId}`);
    return 'settled';
  }

  /**
   * Preview plan change with PREPAID model:
   * Shows proration credit and amount due immediately.
   */
  async previewPlanChange(teamId: string, userId: string, newPlanName: string) {
    await this.assertTeamOwner(teamId, userId);

    let newPlan = await this.getPlanByName(newPlanName);
    this.assertSelfServePlan(newPlan);
    if (!newPlan.stripePriceId) {
      if (!this.stripe.isEnabled() || newPlan.priceMonthly <= 0) {
        throw new BadRequestException(coded('PLAN_WITHOUT_PRICE', `Plan "${newPlanName}" has no Stripe price`, { plan: newPlanName }));
      }
      newPlan = await this.ensureStripePlanArtifacts(newPlan);
    }

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub) {
      throw new BadRequestException(coded('NO_ACTIVE_SUBSCRIPTION', 'No active subscription found'));
    }
    const currentPlan = await this.prisma.plan.findUnique({ where: { id: sub.planId } });
    if (!currentPlan) {
      throw new NotFoundException(coded('CURRENT_PLAN_NOT_FOUND', 'Current plan not found'));
    }
    // As changePlan: a processor subscription's paid plan is not changed here.
    if (sub.stripeSubscriptionId && newPlan.id !== currentPlan.id && newPlan.priceMonthly >= currentPlan.priceMonthly) {
      throw this.processorSubscriptionPlanChange(newPlan);
    }
    if (newPlan.priceMonthly < currentPlan.priceMonthly && !sub.stripeSubscriptionId) {
      const effectiveAt = this.downgradeEffectiveAt({ ...sub, plan: currentPlan });
      if (effectiveAt) {
        return {
          kind: 'scheduled' as const,
          currentPlan: { name: currentPlan.name, displayName: currentPlan.displayName, priceMonthly: currentPlan.priceMonthly },
          newPlan: { name: newPlan.name, displayName: newPlan.displayName, priceMonthly: newPlan.priceMonthly },
          effectiveAt: effectiveAt.toISOString(),
          amountDueNow: 0,
          nextCharge: this.withStudentDiscount(newPlan.priceMonthly, sub.studentDiscountPercent),
          currency: 'usd',
        };
      }
    } else if (newPlan.priceMonthly < currentPlan.priceMonthly) {
      throw new BadRequestException(coded('DOWNGRADE_PREVIEW_NOT_SUPPORTED', 'Downgrade preview is not supported'));
    }
    // A paid plan is never chosen without a saved default card (owner, 2026-11-20).
    if (planRequiresCard(newPlan)) {
      const pm =
        sub.stripeCustomerId && this.stripe.isEnabled()
          ? await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId).catch(() => null)
          : null;
      if (!pm) throw this.cardRequired(newPlan);
    }

    // Calculate proration credit
    const prorationCredit = this.calculateProrationCredit(
      currentPlan.priceMonthly,
      sub.currentPeriodStart || new Date(),
      sub.currentPeriodEnd || new Date(),
    );

    const amountDue = Math.max(
      0,
      this.withStudentDiscount(newPlan.priceMonthly, sub.studentDiscountPercent) - prorationCredit,
    );

    const now = new Date();
    const billingDayOfMonth = now.getDate();
    const nextBillingDate = nextBillingDateAfter(now, billingDayOfMonth);

    return {
      currentPlan: {
        name: currentPlan.name,
        displayName: currentPlan.displayName,
        priceMonthly: currentPlan.priceMonthly,
      },
      targetPlan: {
        name: newPlan.name,
        displayName: newPlan.displayName,
        priceMonthly: newPlan.priceMonthly,
      },
      currency: 'usd',
      dueNow: amountDue,
      subtotal: newPlan.priceMonthly,
      prorationCredit,
      prorationTotal: prorationCredit,
      total: amountDue,
      nextPaymentAt: nextBillingDate.toISOString(),
      currentPeriodEnd: sub.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
      lines: [
        {
          description: `basefyio ${newPlan.displayName} (full month)`,
          amount: newPlan.priceMonthly,
          currency: 'usd',
          proration: false,
        },
        {
          description: `Credit from ${currentPlan.displayName} (unused time)`,
          amount: prorationCredit,
          currency: 'usd',
          proration: true,
        },
      ],
    };
  }

  // ── Billing Account ──────────────────────────────────

  async getBillingAccount(teamId: string) {
    return this.prisma.billingAccount.findUnique({ where: { teamId } });
  }

  async upsertBillingAccount(
    teamId: string,
    userId: string,
    data: {
      companyName?: string;
      taxId?: string;
      vatNumber?: string;
      addressLine1?: string;
      addressLine2?: string;
      city?: string;
      state?: string;
      postalCode?: string;
      country?: string;
      billingEmail?: string;
      phone?: string;
    },
  ) {
    await this.assertTeamOwner(teamId, userId);

    const account = await this.prisma.billingAccount.upsert({
      where: { teamId },
      update: data,
      create: { teamId, ...data },
    });

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (sub?.stripeCustomerId && this.stripe.isEnabled()) {
      try {
        await this.stripe.updateCustomer(sub.stripeCustomerId, {
          name: data.companyName || undefined,
          email: data.billingEmail || undefined,
          phone: data.phone || undefined,
          address: {
            line1: data.addressLine1 || undefined,
            line2: data.addressLine2 || undefined,
            city: data.city || undefined,
            state: data.state || undefined,
            postal_code: data.postalCode || undefined,
            country: data.country || undefined,
          },
        });

        if (data.taxId) {
          try {
            await this.stripe.addCustomerTaxId(sub.stripeCustomerId, 'eu_vat', data.taxId);
          } catch {
            this.logger.warn(`Could not add tax ID for team ${teamId}`);
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to sync billing account to Stripe for team ${teamId}: ${err.message}`);
      }
    }

    return account;
  }

  async getPaymentMethod(teamId: string, userId: string) {
    await this.assertCanViewBilling(teamId, userId);

    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub?.stripeCustomerId || !this.stripe.isEnabled()) return null;

    try {
      const pm = await this.stripe.getDefaultPaymentMethod(sub.stripeCustomerId);
      if (!pm) return null;
      return {
        brand: pm.card?.brand || null,
        last4: pm.card?.last4 || null,
        expMonth: pm.card?.exp_month || null,
        expYear: pm.card?.exp_year || null,
      };
    } catch {
      return null;
    }
  }

  /** Plans with the number of teams on each, so the console can tell which plans are safe to delete. */
  async listManagementPlans() {
    const plans = await this.prisma.plan.findMany({
      orderBy: { priceMonthly: 'asc' },
      include: { _count: { select: { subscriptions: true } } },
    });
    return plans.map(({ _count, ...plan }) => ({ ...plan, subscriptionCount: _count.subscriptions }));
  }

  async updateManagementPlan(
    planName: string,
    data: {
      displayName?: string;
      priceMonthly?: number;
      maxProjects?: number | null;
      maxStorageBytes?: bigint | null;
      maxTeamMembers?: number | null;
      maxDbSizeBytes?: bigint | null;
      maxApiRequests?: number | null;
      maxBandwidthBytes?: bigint | null;
      maxMau?: number | null;
      maxDbConnections?: number | null;
      isPublic?: boolean;
    },
  ) {
    const plan = await this.getPlanByName(planName);
    const prevPrice = plan.priceMonthly;
    const updated = await this.prisma.plan.update({
      where: { id: plan.id },
      data,
    });
    if (this.stripe.isEnabled()) {
      try {
        if (updated.stripeProductId) {
          await this.stripe.getClient().products.update(updated.stripeProductId, {
            name: `basefyio ${updated.displayName}`,
          });
        } else if (updated.priceMonthly > 0) {
          const product = await this.stripe.createProduct(
            `basefyio ${updated.displayName}`,
            `${updated.displayName} plan`,
          );
          await this.prisma.plan.update({
            where: { id: updated.id },
            data: { stripeProductId: product.id },
          });
          updated.stripeProductId = product.id;
        }

        if (updated.priceMonthly > 0 && updated.stripeProductId) {
          let nextPriceId = updated.stripePriceId;
          if (!nextPriceId || prevPrice !== updated.priceMonthly) {
            const price = await this.stripe.createPrice({
              productId: updated.stripeProductId,
              unitAmount: updated.priceMonthly,
              currency: 'usd',
              interval: 'month',
            });
            nextPriceId = price.id;
            await this.prisma.plan.update({
              where: { id: updated.id },
              data: { stripePriceId: nextPriceId },
            });
            updated.stripePriceId = nextPriceId;
          }
          if (prevPrice !== updated.priceMonthly && nextPriceId) {
            const subs = await this.prisma.subscription.findMany({
              where: { planId: updated.id, stripeSubscriptionId: { not: null } },
              select: { id: true, stripeSubscriptionId: true },
            });
            for (const s of subs) {
              if (!s.stripeSubscriptionId) continue;
              try {
                await this.stripe.changeSubscriptionPlan(s.stripeSubscriptionId, nextPriceId);
              } catch (err: any) {
                this.logger.warn(
                  `Failed to migrate stripe subscription ${s.id} to new price: ${err.message}`,
                );
              }
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Stripe sync failed on plan update (${updated.name}): ${err.message}`);
      }
    }
    return updated;
  }

  /** A plan with teams on it is never deleted: that would silently move paying teams to another plan. */
  async deleteManagementPlan(planName: string) {
    const plan = await this.getPlanByName(planName);
    if (plan.name === 'free') {
      throw new BadRequestException('Free plan cannot be deleted');
    }
    const teams = await this.prisma.subscription.count({ where: { planId: plan.id } });
    if (teams > 0) {
      throw new BadRequestException(
        `Plan "${plan.name}" is used by ${teams} team(s). Move them to another plan first.`,
      );
    }
    await this.prisma.plan.delete({ where: { id: plan.id } });
    return { deletedPlan: plan.name };
  }

  async createManagementPlan(data: {
    name: string;
    displayName: string;
    priceMonthly?: number;
    maxProjects?: number | null;
    maxStorageBytes?: bigint | null;
    maxTeamMembers?: number | null;
    maxDbSizeBytes?: bigint | null;
    maxApiRequests?: number | null;
    maxBandwidthBytes?: bigint | null;
    maxMau?: number | null;
    isPublic?: boolean;
  }) {
    const name = data.name.trim().toLowerCase();
    const displayName = data.displayName.trim();
    if (!name || !displayName) {
      throw new BadRequestException('Plan name and display name are required');
    }
    let created = await this.prisma.plan.create({
      data: {
        name,
        displayName,
        priceMonthly: data.priceMonthly ?? 0,
        maxProjects: data.maxProjects ?? null,
        maxStorageBytes: data.maxStorageBytes ?? null,
        maxTeamMembers: data.maxTeamMembers ?? null,
        maxDbSizeBytes: data.maxDbSizeBytes ?? null,
        maxApiRequests: data.maxApiRequests ?? null,
        maxBandwidthBytes: data.maxBandwidthBytes ?? null,
        maxMau: data.maxMau ?? null,
        isPublic: data.isPublic ?? true,
      },
    });
    if (this.stripe.isEnabled() && created.priceMonthly > 0) {
      try {
        const product = await this.stripe.createProduct(
          `basefyio ${created.displayName}`,
          `${created.displayName} plan`,
        );
        const price = await this.stripe.createPrice({
          productId: product.id,
          unitAmount: created.priceMonthly,
          currency: 'usd',
          interval: 'month',
        });
        created = await this.prisma.plan.update({
          where: { id: created.id },
          data: { stripeProductId: product.id, stripePriceId: price.id },
        });
      } catch (err: any) {
        this.logger.warn(`Stripe setup failed for new plan ${created.name}: ${err.message}`);
      }
    }
    return created;
  }

  private mapUsersToManagementPackages(
    users: Array<{
      id: string;
      email: string;
      personalTeam: {
        id: string;
        name: string;
        subscription: {
          status: string;
          plan: { name: string; displayName: string; priceMonthly: number };
        } | null;
      } | null;
    }>,
  ) {
    return users.map((u) => ({
      userId: u.id,
      email: u.email,
      teamId: u.personalTeam?.id ?? null,
      teamName: u.personalTeam?.name ?? null,
      planName: u.personalTeam?.subscription?.plan?.name ?? null,
      planDisplayName: u.personalTeam?.subscription?.plan?.displayName ?? null,
      planPriceMonthly: u.personalTeam?.subscription?.plan?.priceMonthly ?? null,
      subscriptionStatus: u.personalTeam?.subscription?.status ?? null,
    }));
  }

  async listManagementUserPackages() {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        personalTeam: {
          select: {
            id: true,
            name: true,
            subscription: {
              select: {
                status: true,
                plan: {
                  select: { name: true, displayName: true, priceMonthly: true },
                },
              },
            },
          },
        },
      },
    });

    return this.mapUsersToManagementPackages(users);
  }

  async listManagementUserPackagesForUserIds(userIds: string[]) {
    const unique = [...new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0))].slice(
      0,
      100,
    );
    if (unique.length === 0) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: {
        id: true,
        email: true,
        personalTeam: {
          select: {
            id: true,
            name: true,
            subscription: {
              select: {
                status: true,
                plan: {
                  select: { name: true, displayName: true, priceMonthly: true },
                },
              },
            },
          },
        },
      },
    });

    return this.mapUsersToManagementPackages(users);
  }

  async updateManagementUserPackage(userId: string, planName: string) {
    const plan = await this.getPlanByName(planName);
    const personalTeam = await this.prisma.team.findUnique({
      where: { personalForUserId: userId },
      select: { id: true, name: true },
    });
    if (!personalTeam) {
      throw new NotFoundException('Personal team not found for this user');
    }

    await this.prisma.subscription.upsert({
      where: { teamId: personalTeam.id },
      update: { planId: plan.id, status: 'ACTIVE' },
      create: { teamId: personalTeam.id, planId: plan.id, status: 'ACTIVE' },
    });

    return {
      userId,
      teamId: personalTeam.id,
      teamName: personalTeam.name,
      planName: plan.name,
      planDisplayName: plan.displayName,
      planPriceMonthly: plan.priceMonthly,
    };
  }
}
