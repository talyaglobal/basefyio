import { formatUsd } from "./i18n/numbers.ts";

interface Facts {
  plans: Record<
    "free" | "pro",
    { priceUsdPerMonth: number; maxProjects: number; maxTeamMembers: number; databaseGb: number; fileStorageGb: number; apiRequestsPerMonth: number; monthlyActiveUsers: number }
  >;
  launch: { proRegularUsdPerMonth: number };
  enterprise: { startsAtUsdPerMonth: number; regularStartsAtUsdPerMonth: number };
}

/** The numbers of the two plan rows on /about, from plan-facts: `about.facts.values.freePlan` and `.paidPlans`. */
export function aboutPlanArgs({ plans: { free, pro }, launch, enterprise }: Facts, locale: string) {
  const usd = (n: number) => formatUsd(n, locale);
  return {
    free: { price: usd(free.priceUsdPerMonth), projects: free.maxProjects, databaseGb: free.databaseGb, storageGb: free.fileStorageGb },
    paid: {
      proPrice: usd(pro.priceUsdPerMonth),
      proRegular: usd(launch.proRegularUsdPerMonth),
      enterprisePrice: usd(enterprise.startsAtUsdPerMonth),
      enterpriseRegular: usd(enterprise.regularStartsAtUsdPerMonth),
    },
  };
}

/** The numbers of `content.planLine`, the plans in one sentence under a comparison or a glossary term. */
export function planLineArgs({ plans: { free, pro } }: Facts, locale: string) {
  return {
    freePrice: formatUsd(free.priceUsdPerMonth, locale),
    freeProjects: free.maxProjects,
    freeMembers: free.maxTeamMembers,
    freeDatabaseGb: free.databaseGb,
    freeStorageGb: free.fileStorageGb,
    freeRequests: free.apiRequestsPerMonth,
    freeUsers: free.monthlyActiveUsers,
    proPrice: formatUsd(pro.priceUsdPerMonth, locale),
  };
}
