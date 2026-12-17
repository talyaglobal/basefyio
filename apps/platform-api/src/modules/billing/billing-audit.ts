import type { PrismaClient } from '@prisma/client';

/**
 * Paid subscriptions that nothing charges: ACTIVE on a plan with a price, but
 * with no billing day (the renewal job never selects them) and no processor
 * subscription (the processor never bills them). Sign-up with a paid plan used
 * to create exactly these rows. Read-only: it lists, it changes nothing.
 */
export const UNBACKED_PAID_SUBSCRIPTIONS_WHERE = {
  status: 'ACTIVE',
  billingDayOfMonth: null,
  stripeSubscriptionId: null,
  plan: { priceMonthly: { gt: 0 } },
} as const;

export interface UnbackedPaidSubscription {
  subscriptionId: string;
  teamId: string;
  teamName: string | null;
  planName: string;
  priceMonthly: number;
  createdAt: Date;
}

type ReadOnlyPrisma = Pick<PrismaClient, 'subscription'>;

export async function listUnbackedPaidSubscriptions(prisma: ReadOnlyPrisma): Promise<UnbackedPaidSubscription[]> {
  const rows = await prisma.subscription.findMany({
    where: UNBACKED_PAID_SUBSCRIPTIONS_WHERE,
    select: {
      id: true,
      teamId: true,
      createdAt: true,
      team: { select: { name: true } },
      plan: { select: { name: true, priceMonthly: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((r) => ({
    subscriptionId: r.id,
    teamId: r.teamId,
    teamName: r.team?.name ?? null,
    planName: r.plan.name,
    priceMonthly: r.plan.priceMonthly,
    createdAt: r.createdAt,
  }));
}
