import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';

const MICROS_PER_CENT = 10_000n;

/** billedMicros rounded UP to whole cents: a fraction of a cent is never given away. */
export function microsToCentsUp(micros: bigint): number {
  if (micros <= 0n) return 0;
  return Number((micros + MICROS_PER_CENT - 1n) / MICROS_PER_CENT);
}

/** First instant (UTC) of the month `now` is in. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** "YYYY-MM" of the calendar month (UTC) before the one `now` is in: the month that has closed. */
export function closedPeriod(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Webhook side: a Stripe invoice made by AiUsageInvoicingService was paid or failed. Returns true when the
 * invoice was one of ours (metadata.type = ai_usage). Kept as a function so BillingService can call it
 * without depending on the AI module.
 */
export async function recordAiUsageInvoiceOutcome(
  prisma: Pick<PrismaService, 'aiUsageInvoice'>,
  stripeInvoice: any,
  outcome: 'paid' | 'payment_failed',
): Promise<boolean> {
  if (stripeInvoice?.metadata?.type !== 'ai_usage') return false;
  const ref = stripeInvoice.metadata?.ai_usage_invoice_id;
  await prisma.aiUsageInvoice.updateMany({
    where: ref ? { id: String(ref) } : { stripeInvoiceId: String(stripeInvoice.id) },
    data: { status: outcome, stripeInvoiceId: String(stripeInvoice.id) },
  });
  return true;
}

export interface AiInvoicingRun {
  period: string;
  invoiced: number;
  carriedOver: number;
  noPaymentMethod: number;
  failed: number;
}

/**
 * Bills platform-key AI usage (chat and embeddings) once a month.
 *
 * For each team with unbilled ai_usage_events from before the current month (UTC) it sums billed_micros,
 * rounds up to a cent and puts ONE line on ONE Stripe invoice that Stripe charges to the team's default card.
 * (Our own recurring charges are PaymentIntents, not Stripe subscriptions, so a loose invoice item would never
 * be collected; the AI invoice is therefore its own invoice.) The webhook records it as paid, or as
 * payment_failed, which makes AiUsageService refuse platform AI for that team until it is paid.
 *
 * Safety:
 *  - idempotent: ai_usage_invoices is unique on (team_id, period), events are reserved (invoice_id) in the
 *    same transaction that creates the row, and Stripe is called with the row id as idempotency reference;
 *  - catch-up: it runs daily, so a missed 1st, a team that adds a card later, or a Stripe error is picked up
 *    on a later day; rows stuck in `claimed` are resumed first;
 *  - amounts under AI_INVOICE_MIN_USD (default 0.50, Stripe's minimum card charge) stay unbilled and carry
 *    over to the next month;
 *  - a team without a Stripe customer or default card is not billed: its events stay unbilled and it is
 *    logged. The monthly cap in AiUsageService bounds what such a team can run up.
 */
@Injectable()
export class AiUsageInvoicingService {
  private readonly logger = new Logger(AiUsageInvoicingService.name);
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
  ) {}

  /** Off unless AI_USAGE_INVOICING_ENABLED=true: nothing is invoiced (cron or direct call) until the owner switches it on. */
  invoicingEnabled(): boolean {
    return String(this.config.get('AI_USAGE_INVOICING_ENABLED') ?? '').toLowerCase() === 'true';
  }

  /** Smallest amount put on an invoice; below it the usage carries over (default USD 0.50). */
  minMicros(): bigint {
    const raw = Number(this.config.get('AI_INVOICE_MIN_USD') ?? 0.5);
    const usd = Number.isFinite(raw) && raw >= 0.5 ? raw : 0.5;
    return BigInt(Math.round(usd * 1_000_000));
  }

  /** Daily at 03:20 UTC: the 1st bills the closed month, later days catch up. */
  @Cron('20 3 * * *', { timeZone: 'UTC' })
  async scheduled(): Promise<void> {
    if (!this.stripe.isEnabled()) return;
    try {
      const r = await this.run();
      if (r.invoiced || r.failed || r.noPaymentMethod) {
        this.logger.log(
          `AI usage invoicing ${r.period}: ${r.invoiced} invoiced, ${r.carriedOver} carried over, ${r.noPaymentMethod} without a card, ${r.failed} failed`,
        );
      }
    } catch (err: any) {
      this.logger.error(`AI usage invoicing failed: ${err?.message ?? err}`);
    }
  }

  async run(now = new Date()): Promise<AiInvoicingRun> {
    const period = closedPeriod(now);
    const out: AiInvoicingRun = { period, invoiced: 0, carriedOver: 0, noPaymentMethod: 0, failed: 0 };
    if (this.running || !this.invoicingEnabled() || !this.stripe.isEnabled()) return out;
    this.running = true;
    try {
      // 1. Finish what an earlier run reserved but did not get through Stripe.
      const stuck = await this.prisma.aiUsageInvoice.findMany({ where: { status: 'claimed' } });
      for (const row of stuck) {
        if (await this.sendToStripe(row)) out.invoiced++;
        else out.failed++;
      }

      // 2. New invoices for the closed month.
      const before = monthStartUtc(now);
      const groups = await this.prisma.aiUsageEvent.groupBy({
        by: ['teamId'],
        where: { invoiceId: null, createdAt: { lt: before } },
        _sum: { billedMicros: true },
      });
      const min = this.minMicros();
      for (const g of groups) {
        const total = g._sum.billedMicros ?? 0n;
        if (total < min) {
          out.carriedOver++;
          continue;
        }
        const res = await this.invoiceTeam(g.teamId, period, before);
        if (res === 'invoiced') out.invoiced++;
        else if (res === 'no_payment_method') out.noPaymentMethod++;
        else if (res === 'failed') out.failed++;
      }
      return out;
    } finally {
      this.running = false;
    }
  }

  private async invoiceTeam(
    teamId: string,
    period: string,
    before: Date,
  ): Promise<'invoiced' | 'no_payment_method' | 'failed' | 'exists'> {
    const existing = await this.prisma.aiUsageInvoice.findUnique({ where: { teamId_period: { teamId, period } } });
    if (existing) return 'exists'; // later events (if any) carry over to the next month

    const billing = await this.billingTarget(teamId);
    if (!billing) return 'no_payment_method';

    let row;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.aiUsageInvoice.create({
          data: {
            teamId,
            period,
            status: 'claimed',
            billedMicros: 0n,
            amountCents: 0,
            eventCount: 0,
            stripeCustomerId: billing.customerId,
          },
        });
        const claimed = await tx.aiUsageEvent.updateMany({
          where: { teamId, invoiceId: null, createdAt: { lt: before } },
          data: { invoiceId: created.id },
        });
        const agg = await tx.aiUsageEvent.aggregate({
          where: { invoiceId: created.id },
          _sum: { billedMicros: true },
        });
        const micros = agg._sum.billedMicros ?? 0n;
        return tx.aiUsageInvoice.update({
          where: { id: created.id },
          data: { billedMicros: micros, amountCents: microsToCentsUp(micros), eventCount: claimed.count },
        });
      });
    } catch (err: any) {
      if (err?.code === 'P2002') return 'exists'; // another replica got here first
      this.logger.error(`AI usage invoice for team ${teamId} (${period}) could not be reserved: ${err?.message}`);
      return 'failed';
    }
    if (row.amountCents <= 0) {
      // Nothing left to bill (a concurrent run took the events): drop the empty reservation.
      await this.prisma.aiUsageInvoice.delete({ where: { id: row.id } }).catch(() => undefined);
      return 'exists';
    }
    return (await this.sendToStripe(row, billing.paymentMethodId)) ? 'invoiced' : 'failed';
  }

  /** Stripe customer (healed through getOrCreateCustomer) and default card; null when the team has none. */
  private async billingTarget(teamId: string): Promise<{ customerId: string; paymentMethodId: string } | null> {
    const sub = await this.prisma.subscription.findUnique({ where: { teamId } });
    if (!sub?.stripeCustomerId) {
      this.logger.warn(`AI usage of team ${teamId} not invoiced: no Stripe customer`);
      return null;
    }
    try {
      const team = await this.prisma.team.findUnique({ where: { id: teamId }, select: { name: true } });
      const owner = await this.prisma.teamMember.findFirst({
        where: { teamId, role: 'OWNER' },
        select: { user: { select: { email: true } } },
      });
      const customer = await this.stripe.getOrCreateCustomer({
        teamId,
        teamName: team?.name ?? teamId,
        email: owner?.user?.email ?? '',
        existingCustomerId: sub.stripeCustomerId,
      });
      if (customer.id !== sub.stripeCustomerId) {
        await this.prisma.subscription.update({ where: { id: sub.id }, data: { stripeCustomerId: customer.id } });
      }
      const pm = await this.stripe.getDefaultPaymentMethod(customer.id);
      if (!pm) {
        this.logger.warn(`AI usage of team ${teamId} not invoiced: no default card`);
        return null;
      }
      return { customerId: customer.id, paymentMethodId: pm.id };
    } catch (err: any) {
      this.logger.error(`AI usage of team ${teamId} not invoiced: Stripe lookup failed: ${err?.message}`);
      return null;
    }
  }

  /** Creates (or finds) the Stripe invoice for a reserved row. Leaves the row `claimed` on failure. */
  private async sendToStripe(
    row: { id: string; teamId: string; period: string; amountCents: number; stripeCustomerId: string },
    paymentMethodId?: string,
  ): Promise<boolean> {
    try {
      let pmId = paymentMethodId;
      if (!pmId) {
        const pm = await this.stripe.getDefaultPaymentMethod(row.stripeCustomerId);
        if (!pm) throw new Error('no default card');
        pmId = pm.id;
      }
      const inv = await this.stripe.createAiUsageInvoice({
        ref: row.id,
        customerId: row.stripeCustomerId,
        paymentMethodId: pmId,
        amountCents: row.amountCents,
        description: `Platform AI usage, ${row.period}`,
        metadata: { teamId: row.teamId, period: row.period },
      });
      await this.prisma.aiUsageInvoice.update({
        where: { id: row.id },
        data: {
          status: inv.status === 'paid' ? 'paid' : 'open',
          stripeInvoiceId: inv.invoiceId,
          stripeInvoiceItemId: inv.invoiceItemId,
          lastError: null,
        },
      });
      return true;
    } catch (err: any) {
      const msg = String(err?.message ?? err).slice(0, 500);
      this.logger.error(`AI usage invoice ${row.id} (team ${row.teamId}, ${row.period}) not sent to Stripe: ${msg}`);
      await this.prisma.aiUsageInvoice
        .update({ where: { id: row.id }, data: { lastError: msg } })
        .catch(() => undefined);
      return false;
    }
  }
}
