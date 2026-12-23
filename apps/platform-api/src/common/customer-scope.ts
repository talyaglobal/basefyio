import type { Prisma } from '@prisma/client';

/**
 * Customer-only scoping for root-console aggregates (MRR, paying teams, customer counts, capacity profile).
 *
 * A team the owner marked internal (`teams.is_internal`) is left out of every customer KPI but stays
 * visible, counted on its own "Internal" line. Console aggregates only: payments, invoices and anything
 * a customer sees never use these fragments.
 */
export const CUSTOMER_TEAM: Prisma.TeamWhereInput = { isInternal: false };
export const INTERNAL_TEAM: Prisma.TeamWhereInput = { isInternal: true };

/** A project of a customer team. */
export const CUSTOMER_PROJECT: Prisma.ProjectWhereInput = { team: CUSTOMER_TEAM };
export const INTERNAL_PROJECT: Prisma.ProjectWhereInput = { team: INTERNAL_TEAM };

/** A subscription of a customer team. */
export const CUSTOMER_SUBSCRIPTION: Prisma.SubscriptionWhereInput = { team: CUSTOMER_TEAM };
export const INTERNAL_SUBSCRIPTION: Prisma.SubscriptionWhereInput = { team: INTERNAL_TEAM };

/** Usage rows of customer projects / customer teams. */
export const CUSTOMER_PROJECT_USAGE: Prisma.ProjectUsageWhereInput = { project: CUSTOMER_PROJECT };
export const CUSTOMER_TEAM_USAGE: Prisma.TeamUsageWhereInput = { team: CUSTOMER_TEAM };
