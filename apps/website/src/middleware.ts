import { NextResponse, type NextRequest } from "next/server";
import { DOCS_NAV_ITEMS } from "@/app/docs/docs-nav-items";
import { siteLocales } from "@/lib/i18n/enabled";
import { CONTENT_LOCALE_HEADER, decideRoute, LOCALE_HEADER, LOCALE_SOURCE_HEADER } from "@/lib/i18n/routing";
import { contentLocaleOf } from "@/lib/i18n/translations";

/**
 * Turns the decision of src/lib/i18n/routing.ts (three hosts, languages) into a response.
 *
 * Files, Next internals and the website's own API routes are excluded by the
 * matcher — /api/docs-nav is served on every host, /api (exact) is the API
 * reference page on the docs host.
 */
export const config = {
  matcher: ["/((?!_next/|api/|.*\\..*).*)"],
};

const DOCS_SECTIONS = DOCS_NAV_ITEMS.map((i) => i.href.replace(/^\/docs/, "")).filter(Boolean);

export function middleware(req: NextRequest) {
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

  let res: NextResponse;
  if (decision.kind === "redirect") {
    res = NextResponse.redirect(new URL(decision.location), decision.status);
  } else {
    // set() replaces whatever a client sent under these names.
    const headers = new Headers(req.headers);
    headers.set(LOCALE_HEADER, decision.locale);
    headers.set(LOCALE_SOURCE_HEADER, decision.source);
    headers.set(CONTENT_LOCALE_HEADER, contentLocaleOf(decision.rewrite ?? pathname, decision.locale));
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
