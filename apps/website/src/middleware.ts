import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { DOCS_NAV_ITEMS } from "@/app/docs/docs-nav-items";
import { cachedHome, fillDecision, homeVariant } from "@/lib/home-cache";
import { FILL_HEADER, handOver, PAGE_HEADER } from "@/lib/home-pages";
import { siteLocales } from "@/lib/i18n/enabled";
import { CONTENT_LOCALE_HEADER, decideRoute, LOCALE_HEADER, LOCALE_SOURCE_HEADER } from "@/lib/i18n/routing";
import { contentLocaleOf } from "@/lib/i18n/translations";

/**
 * Turns the decision of src/lib/i18n/routing.ts (three hosts, languages) into a response.
 *
 * Files, Next internals and the website's own API routes are excluded by the
 * matcher — /api/docs-nav is served on every host, /api (exact) is the API
 * reference page on the docs host.
 *
 * Runs in the Node.js runtime: the home page's cache (src/lib/home-cache.ts) lives in the memory of the server process.
 */
export const config = {
  runtime: "nodejs",
  matcher: ["/((?!_next/|api/|.*\\..*).*)"],
};

const DOCS_SECTIONS = DOCS_NAV_ITEMS.map((i) => i.href.replace(/^\/docs/, "")).filter(Boolean);

export async function middleware(req: NextRequest, event: NextFetchEvent) {
  const { pathname, search } = req.nextUrl;
  const decision = decideRoute({
    host: req.headers.get("x-forwarded-host") || req.headers.get("host") || "",
    pathname,
    search,
    method: req.method,
    cookie: req.headers.get("cookie"),
    acceptLanguage: req.headers.get("accept-language"),
    // Set by Cloudflare, which stands in front of the three hosts. Trusted for the language of the page
    // and nothing else: whoever reaches the server without Cloudflare can send any value, and changes
    // only their own page. Never base access, prices, tax or consent on it.
    country: req.headers.get("cf-ipcountry"),
    fetchDest: req.headers.get("sec-fetch-dest"),
    enabled: siteLocales(),
    docsSections: DOCS_SECTIONS,
  });

  const variant = homeVariant(
    { method: req.method, pathname, search, headers: req.headers, cookie: (name) => req.cookies.get(name)?.value },
    decision,
  );
  const home = variant && (await cachedHome(variant));
  if (home?.refresh) event.waitUntil(home.refresh);
  // From here to the route the page is this answer's own; null: too many are on their way, so render as usual.
  const handed = home && handOver(home.page);
  if (handed) {
    // Next.js applies the headers of next.config.mjs for "/", the address asked for: private, never kept elsewhere.
    const headers = new Headers(req.headers);
    headers.set(PAGE_HEADER, handed);
    const kept = NextResponse.rewrite(new URL("/api/home-page", req.nextUrl), { request: { headers } });
    kept.headers.set("X-Home-Cache", home.state);
    return kept;
  }

  // The cache's own request brings the decision made for the visitors it renders for.
  const fill = fillDecision(req.headers);

  let res: NextResponse;
  if (decision.kind === "redirect") {
    res = NextResponse.redirect(new URL(decision.location), decision.status);
  } else {
    // set() replaces whatever a client sent under these names.
    const headers = new Headers(req.headers);
    const { locale, source } = fill ?? decision;
    headers.delete(FILL_HEADER);
    headers.set(LOCALE_HEADER, locale);
    headers.set(LOCALE_SOURCE_HEADER, source);
    headers.set(CONTENT_LOCALE_HEADER, contentLocaleOf(decision.rewrite ?? pathname, locale));
    if (decision.rewrite === null) {
      res = NextResponse.next({ request: { headers } });
    } else {
      const url = req.nextUrl.clone();
      url.pathname = decision.rewrite;
      res = NextResponse.rewrite(url, { request: { headers } });
    }
    if (decision.canonical) res.headers.set("Link", `<${decision.canonical}>; rel="canonical"`);
  }
  if (decision.vary) res.headers.append("Vary", "Accept-Language, Cookie");
  return res;
}
