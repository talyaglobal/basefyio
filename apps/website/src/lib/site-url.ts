import { headers } from "next/headers";

import { apexOf, getSiteUrl, isLocalHostname, PRODUCTION_SITE_URL } from "./public-hosts";

export { getSiteUrl, PRODUCTION_SITE_URL };
export { docsUrl, docsPath, statusUrl, getDocsOrigin, getStatusOrigin } from "./public-hosts";

/** Admin app / dashboard (no trailing slash). Override with `NEXT_PUBLIC_APP_URL`. */
export const PRODUCTION_APP_URL = "https://app.basefyio.com";

/** Public REST API origin (no trailing slash). Override with `NEXT_PUBLIC_API_BASE_URL` or `NEXT_PUBLIC_API_URL`. */
export const PRODUCTION_API_URL = "https://api.basefyio.com";

export function getAppPortalUrl(): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  return PRODUCTION_APP_URL;
}

export function getAppSignupUrl(): string {
  return `${getAppPortalUrl()}/signup`;
}

/**
 * The sign-up URL for a chosen plan (`?plan=<name>`), so the dashboard form opens with that plan
 * selected. With no plan it is the plain sign-up URL.
 */
export function signupUrl(plan?: string | null): string {
  const base = getAppSignupUrl();
  const name = plan?.trim();
  return name ? `${base}?plan=${encodeURIComponent(name)}` : base;
}

export function getPublicApiUrl(): string {
  const fromEnv =
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_API_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  return PRODUCTION_API_URL;
}

/**
 * Where the server-side home page reads the public plans from, in the order
 * to try: the configured API origins, the Docker service and a local API (an
 * installation's own API, which must win over the public one), then the
 * public API and the dashboard's proxy. Where the service name does not exist
 * the two local candidates fail in a few milliseconds without a response body.
 * The API serves everything under `/api`; the dashboard has no `/api/billing`
 * route, so it is only asked through its proxy.
 */
export function getBillingPlansFetchEndpoints(): string[] {
  const bases = new Set<string>();
  const add = (u?: string | null) => {
    const t = u?.trim();
    if (t) bases.add(t.replace(/\/$/, ""));
  };
  add(process.env.NEXT_PUBLIC_BILLING_API_URL);
  add(process.env.NEXT_PUBLIC_API_BASE_URL);
  add("http://platform-api:4000");
  add("http://localhost:4000");
  add(getPublicApiUrl());

  const urls = new Set<string>();
  for (const b of Array.from(bases)) urls.add(`${b}/api/billing/plans`);
  urls.add(`${getAppPortalUrl()}/api/proxy/billing/plans`);
  return Array.from(urls);
}

/**
 * Where the server reads a public platform API path from (for example `/api/careers/postings`),
 * in the order to try: the configured origins, the Docker service, a local API, then the public
 * API. Same list as the plans, without the dashboard proxy (it has no careers route).
 */
export function getApiFetchEndpoints(path: string): string[] {
  const bases = new Set<string>();
  const add = (u?: string | null) => {
    const t = u?.trim();
    if (t) bases.add(t.replace(/\/$/, ""));
  };
  add(process.env.NEXT_PUBLIC_BILLING_API_URL);
  add(process.env.NEXT_PUBLIC_API_BASE_URL);
  add("http://platform-api:4000");
  add("http://localhost:4000");
  add(getPublicApiUrl());
  return Array.from(bases).map((b) => `${b}${path}`);
}

/**
 * Origin of the host that was actually asked, subdomain included: robots.txt and
 * the sitemap are per host. `www.` counts as the apex.
 */
export async function getRequestOrigin(): Promise<string> {
  const h = await headers();
  const host = (h.get("x-forwarded-host")?.split(",")[0] || h.get("host") || "").trim().toLowerCase();
  if (!host) return new URL(getSiteUrl()).origin;
  if (isLocalHostname(host)) return `http://${host}`;
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() === "http" ? "http" : "https";
  return new URL(`${proto}://${host.replace(/:\d+$/, "").replace(/^www\./, "")}`).origin;
}

/**
 * Same origin as the current HTTP request (Host / X-Forwarded-*).
 * Use for `metadataBase`, JSON-LD, and absolute canonical / Open Graph URLs.
 */
export async function getSiteUrlFromRequest(): Promise<string> {
  const h = await headers();
  const forwardedHost = h.get("x-forwarded-host")?.split(",")[0]?.trim();
  const hostHeader = forwardedHost || h.get("host")?.trim();

  if (hostHeader) {
    if (isLocalHostname(hostHeader)) {
      return `http://${hostHeader}`.replace(/\/$/, "");
    }

    const rawProto = h.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const proto =
      rawProto === "http" || rawProto === "https" ? rawProto : "https";
    // docs.<apex> and status.<apex> are served from this app too; their
    // canonical base (sitemap, robots, metadataBase) is still the apex.
    return `${proto}://${apexOf(hostHeader.replace(/:\d+$/, ""))}`.replace(/\/$/, "");
  }

  return getSiteUrl();
}
