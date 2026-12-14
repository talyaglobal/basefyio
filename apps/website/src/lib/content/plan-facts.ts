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
  business: describe(data.plans.business),
} as const;

/** Team member limits as one phrase, e.g. "2 on Free, 10 on Pro, 100 on Business". */
export const TEAM_MEMBER_LIMITS = (["free", "pro", "business"] as const)
  .map((k) => `${int(data.plans[k].maxTeamMembers)} on ${data.plans[k].displayName}`)
  .join(", ");

/** Pricing table for the docs page: label plus Free, Pro, Business cells. */
export const PLAN_TABLE_ROWS: Array<[string, string, string, string]> = (() => {
  const keys = ["free", "pro", "business"] as const;
  const row = (label: string, f: (p: PlanData) => string): [string, string, string, string] => [
    label,
    ...(keys.map((k) => f(data.plans[k])) as [string, string, string]),
  ];
  return [
    row("Price per month", (p) => price(p.priceUsdPerMonth)),
    row("Projects", (p) => int(p.maxProjects)),
    row("Database size", (p) => gb(p.databaseGb)),
    row("File storage", (p) => gb(p.fileStorageGb)),
    row("Team members", (p) => int(p.maxTeamMembers)),
    row("Egress per month", (p) => gb(p.egressGbPerMonth)),
    row("API requests per month", (p) => int(p.apiRequestsPerMonth)),
    row("Monthly active users", (p) => (p.monthlyActiveUsers === null ? "Unlimited" : int(p.monthlyActiveUsers))),
  ];
})();

export const PLAN_FACTS = {
  free: `Free plan: ${PLAN.free.price}, ${PLAN.free.projects}, ${PLAN.free.teamMembers}, ${PLAN.free.database}, ${PLAN.free.fileStorage}, ${PLAN.free.apiRequests} and ${PLAN.free.mau}; limits apply per team.`,
  pro: `Pro: ${PLAN.pro.perMonth}, ${PLAN.pro.projects}, ${PLAN.pro.teamMembers}, ${PLAN.pro.database}, ${PLAN.pro.fileStorage}, ${PLAN.pro.apiRequests} and ${PLAN.pro.mau}.`,
  business: `Business: ${PLAN.business.perMonth}, ${PLAN.business.projects}, ${PLAN.business.teamMembers}, ${PLAN.business.database}, ${PLAN.business.fileStorage}, ${PLAN.business.apiRequests}, ${PLAN.business.mau} and priority support.`,
} as const;

export const PLAN_FACT_LINE = `${PLAN_FACTS.free} Paid plans start at ${PLAN.pro.perMonth} (Pro).`;
