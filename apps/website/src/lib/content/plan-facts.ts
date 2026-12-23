import data from "./plan-facts.json";

/**
 * Single source of truth for basefyio plan prices and limits on this website.
 * The numbers live in `plan-facts.json` (read from the public endpoint named in its
 * `source` field on `readAt`). Every sentence and table cell that states a basefyio plan
 * number is built from this file; never type one by hand.
 *
 * `npm run plans:check` (scripts/check-plan-facts.mjs) compares the JSON with the live
 * endpoint; run it before every release. It reads the same JSON file.
 *
 * Limits apply per organization (a team in the code), not per project. On the hosted service every project is its own
 * database and login role on a shared database server; no plan reserves CPU or memory for
 * a project, so copy must not promise dedicated compute.
 */
export const PLAN_DATA = data;

export type PlanKey = keyof typeof data.plans;
type PlanData = (typeof data.plans)[PlanKey];

const int = (n: number) => n.toLocaleString("en-US");
const gb = (n: number) => `${int(n)} GB`;
const price = (n: number) => `$${int(n)}`;

function describe(p: PlanData) {
  return {
    name: p.displayName,
    price: price(p.priceUsdPerMonth),
    perMonth: `${price(p.priceUsdPerMonth)} per month`,
    slashMonth: `${price(p.priceUsdPerMonth)}/month`,
    projects: `${int(p.maxProjects)} projects`,
    teamMembers: `${int(p.maxTeamMembers)} team members`,
    database: `${gb(p.databaseGb)} database`,
    fileStorage: `${gb(p.fileStorageGb)} file storage`,
    apiRequests: `${int(p.apiRequestsPerMonth)} API requests per month`,
    egress: `${gb(p.egressGbPerMonth)} bandwidth per month`,
    mau:
      p.monthlyActiveUsers === null
        ? "no monthly active user limit"
        : `${int(p.monthlyActiveUsers)} monthly active users`,
  };
}

/** Preformatted fragments per plan, for building sentences. */
export const PLAN = {
  free: describe(data.plans.free),
  pro: describe(data.plans.pro),
} as const;

/**
 * Launch pricing and Enterprise. Pro's launch price is the live plan price above; the regular
 * prices apply when launch pricing ends. The end date itself is set in the console
 * (lib/launch-pricing.ts); copy never names a date.
 * Enterprise has a starting price and starting limits; more than those is quoted.
 */
export const LAUNCH = {
  endsAtFallback: data.launch.endsAt,
  proRegular: price(data.launch.proRegularUsdPerMonth),
  proRegularPerMonth: `${price(data.launch.proRegularUsdPerMonth)} per month`,
  proRegularUsd: data.launch.proRegularUsdPerMonth,
} as const;

export const ENTERPRISE = {
  name: data.enterprise.displayName,
  fromUsd: data.enterprise.startsAtUsdPerMonth,
  regularFromUsd: data.enterprise.regularStartsAtUsdPerMonth,
  /** Follows "starting at" or "starts at". */
  from: `${price(data.enterprise.startsAtUsdPerMonth)} per month`,
  regularFrom: `${price(data.enterprise.regularStartsAtUsdPerMonth)} per month`,
  limits: data.enterprise.startingLimits,
} as const;

/** Pro's price as a phrase that says it is the launch price, e.g. "$20 per month (launch price; regular price $45 per month)". */
export const PRO_PRICE_PHRASE = `${PLAN.pro.perMonth} (launch price; the regular price of ${LAUNCH.proRegularPerMonth} applies when launch pricing ends)`;
/** Enterprise as a phrase, e.g. "starting at $450 per month (launch price; regular starting price $600 per month)". */
export const ENTERPRISE_PRICE_PHRASE = `starting at ${ENTERPRISE.from} (launch price; regular starting price ${ENTERPRISE.regularFrom})`;

/** Team member limits as one phrase, e.g. "2 on Free, 10 on Pro". */
export const TEAM_MEMBER_LIMITS = (["free", "pro"] as const)
  .map((k) => `${int(data.plans[k].maxTeamMembers)} on ${data.plans[k].displayName}`)
  .join(", ");

/** The limits the Enterprise starting price includes, as one phrase. */
export const ENTERPRISE_LIMITS_PHRASE = [
  `${int(ENTERPRISE.limits.maxProjects)} projects`,
  `${gb(ENTERPRISE.limits.databaseGb)} database`,
  `${gb(ENTERPRISE.limits.fileStorageGb)} file storage`,
  `${gb(ENTERPRISE.limits.egressGbPerMonth)} bandwidth per month`,
  `${int(ENTERPRISE.limits.apiRequestsPerMonth)} API requests per month`,
].join(", ");

/** Pricing table for the docs page: label plus Free, Pro and Enterprise (starting limits) cells. */
export const PLAN_TABLE_ROWS: Array<[string, string, string, string]> = (() => {
  const keys = ["free", "pro"] as const;
  type Limits = Omit<PlanData, "displayName" | "priceUsdPerMonth" | "prioritySupport" | "monthlyActiveUsers"> & { monthlyActiveUsers: number | null };
  const row = (label: string, f: (p: Limits) => string): [string, string, string, string] => [
    label,
    ...(keys.map((k) => f(data.plans[k])) as [string, string]),
    f(ENTERPRISE.limits),
  ];
  return [
    [
      "Price per month",
      price(data.plans.free.priceUsdPerMonth),
      `${price(data.plans.pro.priceUsdPerMonth)} (launch price; regular ${LAUNCH.proRegular})`,
      `Starting at ${price(ENTERPRISE.fromUsd)} (launch price; regular starting price ${price(ENTERPRISE.regularFromUsd)})`,
    ],
    row("Projects", (p) => int(p.maxProjects)),
    row("Database size", (p) => gb(p.databaseGb)),
    row("File storage", (p) => gb(p.fileStorageGb)),
    row("Team members", (p) => int(p.maxTeamMembers)),
    row("Bandwidth (egress) per month", (p) => gb(p.egressGbPerMonth)),
    row("API requests per month", (p) => int(p.apiRequestsPerMonth)),
    row("Monthly active users", (p) => p.monthlyActiveUsers === null ? "No limit" : int(p.monthlyActiveUsers)),
  ];
})();

export const PLAN_FACTS = {
  free: `Free plan: ${PLAN.free.price}, ${PLAN.free.projects}, ${PLAN.free.teamMembers}, ${PLAN.free.database}, ${PLAN.free.fileStorage}, ${PLAN.free.apiRequests} and ${PLAN.free.mau}; limits apply per organization.`,
  pro: `Pro: ${PRO_PRICE_PHRASE}, ${PLAN.pro.projects}, ${PLAN.pro.teamMembers}, ${PLAN.pro.database}, ${PLAN.pro.fileStorage}, ${PLAN.pro.apiRequests} and ${PLAN.pro.mau}.`,
  enterprise: `Enterprise: ${ENTERPRISE_PRICE_PHRASE}, with ${ENTERPRISE_LIMITS_PHRASE}, daily backups and priority support; higher limits are quoted after an assessment.`,
} as const;

export const PLAN_FACT_LINE = `${PLAN_FACTS.free} Paid plans start at ${PLAN.pro.perMonth} (Pro, launch price).`;
