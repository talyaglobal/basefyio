/**
 * The home page from memory. One render costs hundreds of milliseconds of CPU on the server and gives the same
 * page to everybody who shares the few things it depends on (HomeVariant), so the middleware answers most
 * visits from page-cache.ts. docs/ops/home-page-cache.md explains the design.
 *
 * THE RULE that keeps one visitor's page from another: the render that fills the cache is a request of
 * our own to this same server, and it carries nothing of the visitor's request but the variant. What
 * is not in HomeVariant cannot reach the page. A home page that starts to depend on something else of the
 * request must get it added here, or it renders as if the visitor had not sent it.
 */
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { LOCALE_HEADER, LOCALE_SOURCE_HEADER, type RouteDecision, type SiteLocaleSource } from "./i18n/routing.ts";
import { putPage } from "./home-pages.ts";
import { pageCache, type CachedPage } from "./page-cache.ts";
import { getSiteUrl, isLocalHostname } from "./public-hosts.ts";
import { hasSignedInMarker, SIGNED_IN_MARKERS } from "./signed-in.ts";

/** Everything the home page depends on besides the release and the public data. */
export interface HomeVariant {
  /** Host and protocol as the page's canonical address uses them. */
  host: string;
  proto: "http" | "https";
  locale: string;
  source: SiteLocaleSource;
  /** The header shows "Dashboard" instead of "Sign in". */
  signedIn: boolean;
}

/** Marks our own request; its value proves that this process sent it. */
export const FILL_HEADER = "x-bf-home-fill";
const FILL_TOKEN = randomUUID();

/** Rendered by app/page.tsx when an upstream did not answer. */
export const PARTIAL_MARK = 'data-home-data="partial"';

const FILL_TIMEOUT_MS = 8_000;

const zip = promisify(gzip);

const cached = pageCache({ freshMs: 30_000, maxAgeMs: 60_000, partialMs: 5_000, retryMs: 10_000, max: 24 });

export interface HomeRequest {
  method: string;
  pathname: string;
  search: string;
  headers: Headers;
  cookie: (name: string) => string | undefined;
}

/** The variant to answer from the cache, or null when the request has to be rendered. */
export function homeVariant(req: HomeRequest, decision: RouteDecision, siteUrl = getSiteUrl()): HomeVariant | null {
  if (req.method !== "GET" || req.pathname !== "/") return null;
  // The docs and status hosts rewrite "/" to pages of their own. The query is part of what React hydrates.
  if (decision.kind !== "render" || decision.rewrite !== null || req.search) return null;
  if (req.headers.has(FILL_HEADER)) return null;
  // A client-side navigation or prefetch asks this same address for the RSC payload. Next.js hides its marks
  // (RSC, _rsc) from the middleware, but only a page load accepts text/html.
  if (!req.headers.get("accept")?.includes("text/html")) return null;
  const dest = req.headers.get("sec-fetch-dest");
  if (dest && dest !== "document") return null;

  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0].trim().toLowerCase();
  // Only the configured site address. Any other name, a local one or an IP address too, is the caller's choice:
  // each would make an entry of its own and push the site's own pages out.
  if (host !== new URL(siteUrl).host) return null;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0].trim();
  return {
    host,
    // As getSiteUrlFromRequest() reads it: a local address is always http.
    proto: isLocalHostname(host) || proto === "http" ? "http" : "https",
    locale: decision.locale,
    source: decision.source,
    signedIn: hasSignedInMarker(req.cookie),
  };
}

/** The whole request that fills the cache: made from the variant alone. */
export function fillHeaders(v: HomeVariant, token = FILL_TOKEN): Record<string, string> {
  return {
    [FILL_HEADER]: token,
    [LOCALE_HEADER]: v.locale,
    [LOCALE_SOURCE_HEADER]: v.source,
    "x-forwarded-host": v.host,
    "x-forwarded-proto": v.proto,
    accept: "text/html",
    "accept-encoding": "identity",
    // A name Next.js knows as a reader that needs <title> and the metadata in <head>. For other names it may stream
    // them into <body>, which is no use to a page that is sent whole, and wrong for a crawler that gets it.
    "user-agent": "basefyio-home-cache (as Bingbot)",
    ...(v.signedIn ? { cookie: `${SIGNED_IN_MARKERS[0]}=1` } : {}),
  };
}

/** The language decision our own request carries, or null for everybody else's. */
export function fillDecision(headers: Headers, token = FILL_TOKEN): { locale: string; source: SiteLocaleSource } | null {
  if (headers.get(FILL_HEADER) !== token) return null;
  const locale = headers.get(LOCALE_HEADER);
  const source = headers.get(LOCALE_SOURCE_HEADER);
  return locale && source ? { locale, source: source as SiteLocaleSource } : null;
}

/** Checks a rendered page before anybody else gets it: whole, and in the language it was rendered for. */
export function acceptPage(res: { status: number; headers: Headers }, html: string, v: HomeVariant): Pick<CachedPage, "headers" | "partial"> {
  if (res.status !== 200) throw new Error(`status ${res.status}`);
  if (!res.headers.get("content-type")?.startsWith("text/html")) throw new Error("not a page");
  const tag = /<html\b[^>]*>/.exec(html)?.[0] ?? "";
  if (!tag.includes(` lang="${v.locale}"`) || !tag.includes(` data-locale-source="${v.source}"`)) throw new Error(`wrong language: ${tag.slice(0, 80)}`);
  if (!html.trimEnd().endsWith("</html>")) throw new Error("cut off");
  const headers: Record<string, string> = {};
  for (const name of ["content-type", "link", "vary"]) {
    const value = res.headers.get(name);
    if (value) headers[name] = value;
  }
  return { headers, partial: html.includes(PARTIAL_MARK) };
}

async function renderHome(v: HomeVariant, port: string): Promise<CachedPage> {
  const res = await fetch(`http://127.0.0.1:${port}/`, {
    headers: fillHeaders(v),
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(FILL_TIMEOUT_MS),
  });
  const html = await res.text();
  const page = { ...acceptPage(res, html, v), gzip: new Uint8Array(await zip(html)), id: "" };
  page.id = putPage(page);
  return page;
}

/** The page for this variant, or null: then render it the usual way. HOME_PAGE_CACHE=off switches the cache off. */
export async function cachedHome(v: HomeVariant) {
  // Next.js sets PORT to the port it listens on. `next dev` renders every time.
  const port = process.env.PORT;
  if (!port || process.env.HOME_PAGE_CACHE === "off" || process.env.NODE_ENV !== "production") return null;
  const key = [v.proto, v.host, v.locale, v.source, v.signedIn ? "in" : "out"].join(" ");
  return cached(key, () => renderHome(v, port));
}
