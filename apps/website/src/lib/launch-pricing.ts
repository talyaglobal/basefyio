import data from "@/lib/content/plan-facts.json";
import { fetchFirstJson } from "@/lib/upstream-json";
import { getApiFetchEndpoints } from "@/lib/site-url";
import { launchView, mergeLaunchPricing, type LaunchPricing, type LaunchView } from "@/lib/launch-pricing-core";

export type { LaunchPricing, LaunchView };

/** plan-facts.json: used when the endpoint does not answer. */
export const LAUNCH_FALLBACK: LaunchPricing = {
  endsAt: data.launch.endsAt,
  proRegularUsd: data.launch.proRegularUsdPerMonth,
  enterpriseLaunchFromUsd: data.enterprise.startsAtUsdPerMonth,
  enterpriseRegularFromUsd: data.enterprise.regularStartsAtUsdPerMonth,
};

/**
 * The launch pricing ROOT set in the console (`GET /api/billing/launch-pricing`), kept for 60 s (shown for at most 120 s).
 * Whether it is running is worked out for the moment of the render (launchView), so a page
 * drops the launch label with the end date; the home page, which is kept for up to a minute
 * (home-cache.ts), within a minute of it.
 */
export async function getLaunchView(now: Date = new Date()): Promise<LaunchView> {
  return (await getLaunchReading(now)).view;
}

/** The same, with whether the endpoint answered (`live`) or plan-facts.json stands in for it. */
export async function getLaunchReading(now: Date = new Date()): Promise<{ view: LaunchView; live: boolean }> {
  const live = await fetchFirstJson<Record<string, unknown>>(
    "launch-pricing",
    getApiFetchEndpoints("/api/billing/launch-pricing"),
    { next: { revalidate: 60 } },
    1500,
    (v) => !!v && typeof v === "object" && "endsAt" in v,
    { warmMs: 6 * 60 * 60_000 },
  );
  return { view: launchView(mergeLaunchPricing(LAUNCH_FALLBACK, live), now), live: live !== null };
}
