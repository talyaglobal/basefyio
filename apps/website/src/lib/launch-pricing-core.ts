/**
 * Launch pricing, the pure part (no imports, so `node --test` runs it as is; see
 * launch-pricing-core.test.ts). The live values come from `GET /api/billing/launch-pricing`
 * (set by ROOT in the console); lib/launch-pricing.ts reads them and falls back to
 * plan-facts.json. Whether launch pricing is running is decided here at render time, from the
 * end date, never from a cached flag, so a page never keeps the label past the end date for
 * longer than it is cached.
 */

export type LaunchPricing = {
  /** ISO date-time the launch prices end, or null when no launch pricing is running. */
  endsAt: string | null;
  proRegularUsd: number;
  enterpriseLaunchFromUsd: number;
  enterpriseRegularFromUsd: number;
};

/** What the cards and the FAQ print for one moment in time. */
export type LaunchView = {
  active: boolean;
  /** "30 June 2027", UTC; null when not active. */
  endsOn: string | null;
  proRegularUsd: number;
  /** The Enterprise starting price charged at this moment. */
  enterpriseFromUsd: number;
  /** The Enterprise regular starting price; shown next to the launch price while active. */
  enterpriseRegularFromUsd: number;
};

const isPositiveInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/** A server answer, field by field over the fallback; anything malformed keeps the fallback. */
export function mergeLaunchPricing(fallback: LaunchPricing, live: unknown): LaunchPricing {
  if (!live || typeof live !== "object") return fallback;
  const v = live as Record<string, unknown>;
  const endsAt =
    v.endsAt === null
      ? null
      : typeof v.endsAt === "string" && !Number.isNaN(Date.parse(v.endsAt))
        ? v.endsAt
        : fallback.endsAt;
  return {
    endsAt,
    proRegularUsd: isPositiveInt(v.proRegularUsd) ? v.proRegularUsd : fallback.proRegularUsd,
    enterpriseLaunchFromUsd: isPositiveInt(v.enterpriseLaunchFromUsd) ? v.enterpriseLaunchFromUsd : fallback.enterpriseLaunchFromUsd,
    enterpriseRegularFromUsd: isPositiveInt(v.enterpriseRegularFromUsd) ? v.enterpriseRegularFromUsd : fallback.enterpriseRegularFromUsd,
  };
}

export function isLaunchActive(p: LaunchPricing, now: Date = new Date()): boolean {
  if (!p.endsAt) return false;
  const end = Date.parse(p.endsAt);
  return Number.isFinite(end) && end > now.getTime();
}

/** "30 June 2027" in UTC. */
export function formatLaunchEnd(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export function launchView(p: LaunchPricing, now: Date = new Date()): LaunchView {
  const active = isLaunchActive(p, now);
  return {
    active,
    endsOn: active && p.endsAt ? formatLaunchEnd(p.endsAt) : null,
    proRegularUsd: p.proRegularUsd,
    enterpriseFromUsd: active ? p.enterpriseLaunchFromUsd : p.enterpriseRegularFromUsd,
    enterpriseRegularFromUsd: p.enterpriseRegularFromUsd,
  };
}

export const usd = (n: number): string => `$${n.toLocaleString("en-US")}`;

/**
 * One sentence on what basefyio costs, for the pricing FAQ and its JSON-LD. `pro` is the live
 * Pro plan price in whole dollars (what Stripe charges today).
 */
export function costSentence(v: LaunchView, free: string, proUsd: number | null): string {
  const parts: string[] = [free];
  if (proUsd !== null) {
    parts.push(
      v.active
        ? `Pro ${usd(proUsd)} per month, the launch price until ${v.endsOn}; after that the regular price of ${usd(v.proRegularUsd)} per month applies`
        : `Pro ${usd(proUsd)} per month`,
    );
  }
  parts.push(
    v.active
      ? `Enterprise from ${usd(v.enterpriseFromUsd)} per month, the launch price until ${v.endsOn} (regular price from ${usd(v.enterpriseRegularFromUsd)} per month), quoted for the limits you need`
      : `Enterprise from ${usd(v.enterpriseFromUsd)} per month, quoted for the limits you need`,
  );
  return parts.join("; ");
}
