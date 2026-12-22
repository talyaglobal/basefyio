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
 * Limits apply per team, not per project. On the hosted service every project is its own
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
    egress: `${gb(p.egressGbPerMonth)} egress per month`,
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
 * prices apply when launch pricing ends. The end date itself is set in the console and read
 * live by the pricing pages (lib/launch-pricing.ts); static copy never names a date.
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
  from: `from ${price(data.enterprise.startsAtUsdPerMonth)} per month`,
  regularFrom: `from ${price(data.enterprise.regularStartsAtUsdPerMonth)} per month`,
} as const;

/** Pro's price as a phrase that says it is the launch price, e.g. "$20 per month (launch price; regular price $45 per month)". */
export const PRO_PRICE_PHRASE = `${PLAN.pro.perMonth} (launch price; the regular price of ${LAUNCH.proRegularPerMonth} applies when launch pricing ends)`;
/** Enterprise as a phrase, e.g. "from $450 per month (launch price; regular from $600 per month), quoted for your workload". */
export const ENTERPRISE_PRICE_PHRASE = `${ENTERPRISE.from} (launch price; regular price ${ENTERPRISE.regularFrom}), quoted for your workload`;

/** Team member limits as one phrase, e.g. "2 on Free, 10 on Pro". */
export const TEAM_MEMBER_LIMITS = (["free", "pro"] as const)
  .map((k) => `${int(data.plans[k].maxTeamMembers)} on ${data.plans[k].displayName}`)
  .join(", ");

/** Pricing table for the docs page: label plus Free and Pro cells. */
export const PLAN_TABLE_ROWS: Array<[string, string, string]> = (() => {
  const keys = ["free", "pro"] as const;
  const row = (label: string, f: (p: PlanData) => string): [string, string, string] => [
    label,
    ...(keys.map((k) => f(data.plans[k])) as [string, string]),
  ];
  return [
    row("Price per month", (p) => price(p.priceUsdPerMonth)),
    row("Projects", (p) => int(p.maxProjects)),
    row("Database size", (p) => gb(p.databaseGb)),
    row("File storage", (p) => gb(p.fileStorageGb)),
    row("Team members", (p) => int(p.maxTeamMembers)),
    row("Egress per month", (p) => gb(p.egressGbPerMonth)),
    row("API requests per month", (p) => int(p.apiRequestsPerMonth)),
    row("Monthly active users", (p) => int(p.monthlyActiveUsers)),
  ];
})();

export const PLAN_FACTS = {
  free: `Free plan: ${PLAN.free.price}, ${PLAN.free.projects}, ${PLAN.free.teamMembers}, ${PLAN.free.database}, ${PLAN.free.fileStorage}, ${PLAN.free.apiRequests} and ${PLAN.free.mau}; limits apply per team.`,
  pro: `Pro: ${PRO_PRICE_PHRASE}, ${PLAN.pro.projects}, ${PLAN.pro.teamMembers}, ${PLAN.pro.database}, ${PLAN.pro.fileStorage}, ${PLAN.pro.apiRequests} and ${PLAN.pro.mau}.`,
  enterprise: `Enterprise: ${ENTERPRISE_PRICE_PHRASE}, with limits set in a contract, daily backups and priority support.`,
} as const;

export const PLAN_FACT_LINE = `${PLAN_FACTS.free} Paid plans start at ${PLAN.pro.perMonth} (Pro, launch price).`;
