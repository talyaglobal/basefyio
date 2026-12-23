import { formatUsd } from "./i18n/numbers.ts";

interface Facts {
  plans: Record<"free" | "pro", { priceUsdPerMonth: number; maxProjects: number; databaseGb: number; fileStorageGb: number }>;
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
