/**
 * Live platform data for the home page and /pricing, read on the server from the public
 * endpoints: plans and usage rates (platform API), the changelog (dashboard app), the status
 * summary (platform API) and the client package versions (npm registry).
 *
 * Every loader has its own time budget and returns null (or an empty list) when nothing
 * answers in time. Callers then drop the block to one plain sentence; no loader ever falls
 * back to typed-in numbers.
 */
import { formatFigure, formatNumber, formatUsd } from "@/lib/i18n/numbers";
import type { Translator } from "@/i18n/translator";
import planFacts from "@/lib/content/plan-facts.json";
import { readRelease, type ReleaseRead } from "@/lib/changelog-read";
import { offeredPlans } from "@/lib/offered-plans";
import { fetchFirstJson, type UpstreamOptions } from "@/lib/upstream-json";
import { PRODUCTION_APP_URL, getApiFetchEndpoints, getAppPortalUrl, getBillingPlansFetchEndpoints } from "@/lib/site-url";
import { getStatusFetchEndpoints } from "@/lib/status-endpoints";
import type { PublicStatus } from "@/lib/status-types";

/**
 * One time budget for all the candidate endpoints of a loader, so a hung upstream cannot hold
 * the render open (see upstream-json.ts). On timeout the page renders as if nothing answered.
 */
const UPSTREAM_BUDGET_MS = 1500;

/**
 * Plans and rates are kept as long as the launch pricing (launch-pricing.ts): a price changed in the console shows
 * within a minute, two when the API is slow (upstream-json.ts), and a visit does not wait for two API calls.
 */
const PRICES_TTL_S = 60;

/** What every page shows (or /pricing and the home page) is read in the background, never while a visitor waits. */
const WARM: UpstreamOptions = { warmMs: 6 * 60 * 60_000 };

// ── Plans and rates ─────────────────────────────────────────────────────────

export type PublicPlan = {
  id: string;
  name: string;
  displayName: string;
  /** USD cents per month. */
  priceMonthly: number;
  maxProjects: number | null;
  maxStorageBytes: number | string | null;
  maxDbSizeBytes: number | string | null;
  maxTeamMembers: number | null;
  maxApiRequests: number | null;
  maxBandwidthBytes: number | string | null;
  maxMau: number | null;
  isPublic: boolean;
  /** What Functions enforces on this plan; absent from older servers. */
  functionLimits?: {
    functionsPerProject: number;
    callsPerMonth: number;
    wallClockSeconds: number;
    memoryMb: number;
    concurrency: number;
    scheduleMinMinutes: number;
  };
  /** Whether projects may compute embeddings with the platform's key (otherwise their own key). */
  embeddingsWithPlatformKey?: boolean;
  features?: Record<string, unknown> | null;
};

export type PlansReading = { plans: PublicPlan[]; readAt: string };

/** Public plans, cheapest first, with the time they were read; null when no endpoint answered. */
export async function getPublicPlans(): Promise<PlansReading | null> {
  const data = await fetchFirstJson<PublicPlan[]>(
    "plans",
    getBillingPlansFetchEndpoints(),
    { next: { revalidate: PRICES_TTL_S } },
    UPSTREAM_BUDGET_MS,
    (v) => Array.isArray(v) && v.length > 0,
    WARM,
  );
  if (!data) return null;
  const plans = offeredPlans(data, Object.keys(planFacts.plans));
  return plans.length > 0 ? { plans, readAt: new Date().toISOString() } : null;
}

export type PublicRates = {
  computeTiers: Array<{ name: string; vcpu: number; memoryGb: number; hourlyUsd: number; monthlyUsd?: number }>;
  diskUsdPerGbMonth: number;
  egressUsdPerGb: number;
  apiRequestsUsdPerMillion: number;
};

export type RatesReading = { rates: PublicRates; readAt: string };

/** Same endpoints as the plans, one path over. */
export async function getPublicRates(): Promise<RatesReading | null> {
  const rates = await fetchFirstJson<PublicRates>(
    "rates",
    getBillingPlansFetchEndpoints().map((url) => url.replace(/\/plans$/, "/rates")),
    { next: { revalidate: PRICES_TTL_S } },
    UPSTREAM_BUDGET_MS,
    (v) => Array.isArray(v?.computeTiers),
    WARM,
  );
  return rates ? { rates, readAt: new Date().toISOString() } : null;
}

function toNumber(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** The plans' words come from the `pricing` messages; the figures and their units are formatted here. */
type PlanTranslator = Translator<"pricing">;

/** A null, zero or negative limit is not enforced: it reads "No limit". */
function isCapped(n: number | null): n is number {
  return n !== null && n > 0;
}

/** Binary gigabytes, as the plans are defined (1 GB = 1024 MB); whole numbers. */
export function formatPlanBytes(v: number | string | null | undefined, t: PlanTranslator, locale: string): string {
  const n = toNumber(v);
  if (!isCapped(n)) return t("planValues.noLimit");
  const gb = n / 1024 ** 3;
  if (gb >= 1024 && Number.isInteger(gb / 1024)) return `${formatNumber(gb / 1024, locale)} TB`;
  const rounded = gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10;
  return `${formatNumber(rounded, locale)} GB`;
}

export function formatPlanCount(v: number | null | undefined, t: PlanTranslator, locale: string): string {
  const n = toNumber(v);
  return isCapped(n) ? formatNumber(n, locale) : t("planValues.noLimit");
}

export function formatPlanPrice(cents: number, locale: string): string {
  return formatUsd(cents / 100, locale, { cents: true });
}

export function hasPrioritySupport(plan: PublicPlan): boolean {
  return plan.features?.prioritySupport === true;
}

/** The rows of the plan table: label, then one cell per plan, in plan order. */
export function planTableRows(plans: PublicPlan[], t: PlanTranslator, locale: string): Array<{ label: string; cells: string[] }> {
  const fl = plans.map((p) => p.functionLimits);
  const withFunctions = fl.every((f) => !!f);
  const fnRow = (label: string, cell: (f: NonNullable<PublicPlan["functionLimits"]>) => string) => ({
    label,
    cells: fl.map((f) => cell(f!)),
  });
  const functionRows = withFunctions
    ? [
        fnRow(t("planRows.functionsPerProject"), (f) => formatPlanCount(f.functionsPerProject, t, locale)),
        fnRow(t("planRows.functionCalls"), (f) => formatPlanCount(f.callsPerMonth, t, locale)),
        fnRow(t("planRows.functionDuration"), (f) => `${formatFigure(f.wallClockSeconds, locale)} s`),
        fnRow(t("planRows.functionMemory"), (f) => `${formatFigure(f.memoryMb, locale)} MB`),
        fnRow(t("planRows.functionConcurrency"), (f) => formatPlanCount(f.concurrency, t, locale)),
        fnRow(t("planRows.cronInterval"), (f) => `${formatFigure(f.scheduleMinMinutes, locale)} min`),
      ]
    : [];
  const embeddingRows =
    plans.length > 0 && plans.every((p) => typeof p.embeddingsWithPlatformKey === "boolean")
      ? [
          {
            label: t("planRows.embeddings"),
            cells: plans.map((p) => (p.embeddingsWithPlatformKey ? t("planValues.included") : "\u2014")),
          },
        ]
      : [];
  return [
    { label: t("planRows.price"), cells: plans.map((p) => formatPlanPrice(p.priceMonthly, locale)) },
    { label: t("limitNames.projects"), cells: plans.map((p) => formatPlanCount(p.maxProjects, t, locale)) },
    { label: t("limitNames.databaseSize"), cells: plans.map((p) => formatPlanBytes(p.maxDbSizeBytes, t, locale)) },
    { label: t("limitNames.fileStorage"), cells: plans.map((p) => formatPlanBytes(p.maxStorageBytes, t, locale)) },
    { label: t("limitNames.apiRequests"), cells: plans.map((p) => formatPlanCount(p.maxApiRequests, t, locale)) },
    { label: t("limitNames.bandwidth"), cells: plans.map((p) => formatPlanBytes(p.maxBandwidthBytes, t, locale)) },
    { label: t("limitNames.activeUsers"), cells: plans.map((p) => formatPlanCount(p.maxMau, t, locale)) },
    { label: t("planRows.members"), cells: plans.map((p) => formatPlanCount(p.maxTeamMembers, t, locale)) },
    ...functionRows,
    ...embeddingRows,
    { label: t("planRows.support"), cells: plans.map((p) => (hasPrioritySupport(p) ? t("planValues.priority") : "—")) },
  ];
}

// ── Changelog ───────────────────────────────────────────────────────────────

export type ChangelogEntry = { slug: string; date: string; title: string; version?: string; summary?: string; kind?: "feature" | "bugfix" | "improvement" | "breaking" };

export type ChangelogReading = { entries: ChangelogEntry[]; origin: string; readAt: string };

/** The changelog lives in the dashboard app; its list endpoint is public. Newest first. */
export async function getChangelog(): Promise<ChangelogReading | null> {
  const origins = Array.from(new Set([getAppPortalUrl(), PRODUCTION_APP_URL]));
  const entries = await fetchFirstJson<ChangelogEntry[]>(
    "changelog",
    origins.map((o) => `${o}/api/changelog`),
    { next: { revalidate: 60 } },
    UPSTREAM_BUDGET_MS,
    (v) => Array.isArray(v) && v.length > 0 && typeof v[0]?.slug === "string",
    WARM,
  );
  if (!entries) return null;
  return { entries, origin: getAppPortalUrl(), readAt: new Date().toISOString() };
}

export type ReleaseNotes = ChangelogEntry & { body: string };

/** One release (`GET /api/changelog/:slug` of the dashboard app); a slow server is not reported as a missing release. */
export async function getRelease(slug: string): Promise<ReleaseRead<ReleaseNotes, ChangelogEntry>> {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) return { state: "missing" };
  const [entry, list] = await Promise.all([getReleaseNotes(slug), getChangelog()]);
  return readRelease(slug, entry, list?.entries ?? null);
}

async function getReleaseNotes(slug: string): Promise<ReleaseNotes | null> {
  const origins = Array.from(new Set([getAppPortalUrl(), PRODUCTION_APP_URL]));
  return fetchFirstJson<ReleaseNotes>(
    `changelog-${slug}`,
    origins.map((o) => `${o}/api/changelog/${slug}`),
    { next: { revalidate: 60 } },
    UPSTREAM_BUDGET_MS,
    (v) => typeof v?.slug === "string" && typeof v?.body === "string",
  );
}

/** The newest entry that names a version. */
export function latestRelease(reading: ChangelogReading | null): ChangelogEntry | null {
  return reading?.entries.find((e) => e.version) ?? null;
}

// ── Status ──────────────────────────────────────────────────────────────────

export async function getStatusSummary(): Promise<PublicStatus | null> {
  return fetchFirstJson<PublicStatus>(
    "status-summary",
    getStatusFetchEndpoints("public"),
    { next: { revalidate: 60 } },
    UPSTREAM_BUDGET_MS,
    (v) => Array.isArray(v?.components) && v.components.length > 0,
    { ...WARM, staleOnErrorMs: 0 }, // Status is never shown from an old answer.
  );
}

// ── npm registry ────────────────────────────────────────────────────────────

/** The version npm reports as latest for a package, or null when the registry does not answer in time. */
export async function getRegistryVersion(pkg: string): Promise<string | null> {
  const data = await fetchFirstJson<{ version?: string }>(
    `npm-${pkg}`,
    [`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`],
    { next: { revalidate: 3600 } },
    UPSTREAM_BUDGET_MS,
    (v) => typeof v?.version === "string" && /^\d+\.\d+\.\d+/.test(v.version),
    WARM,
  );
  return data?.version ?? null;
}

// ── Careers ─────────────────────────────────────────────────────────────────

/** A posting as `GET /api/careers/postings[/:slug]` returns it. The Markdown fields come only with the single posting. */
export type PublicPosting = {
  slug: string;
  title: string;
  team: string;
  location: string | null;
  workMode: "REMOTE" | "HYBRID" | "ONSITE" | null;
  employmentType: "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERNSHIP" | null;
  compensation: string | null;
  summary: string;
  publishedAt: string | null;
  closesAt: string | null;
  openApplication?: boolean;
  about?: string;
  responsibilities?: string;
  requirements?: string;
  niceToHave?: string | null;
  offer?: string | null;
};

export type PostingsReading = { accepting: boolean; items: PublicPosting[] };

/** The slug of the built-in general application. */
export const OPEN_APPLICATION_SLUG = "open-application";

const POSTING_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;

/** The open postings and whether applications are accepted; null when the API does not answer in time. */
export async function getOpenPostings(): Promise<PostingsReading | null> {
  return fetchFirstJson<PostingsReading>(
    "careers-postings",
    getApiFetchEndpoints("/api/careers/postings"),
    { next: { revalidate: 60 } },
    UPSTREAM_BUDGET_MS,
    (v) => Array.isArray(v?.items) && typeof v?.accepting === "boolean",
  );
}

/** One open posting with its Markdown sections; null when it is closed, unknown or the API does not answer. */
export async function getPosting(slug: string): Promise<PublicPosting | null> {
  if (!POSTING_SLUG.test(slug)) return null;
  return fetchFirstJson<PublicPosting>(
    "careers-posting",
    getApiFetchEndpoints(`/api/careers/postings/${slug}`),
    { next: { revalidate: 60 } },
    UPSTREAM_BUDGET_MS,
    (v) => typeof v?.slug === "string" && typeof v?.title === "string",
  );
}
