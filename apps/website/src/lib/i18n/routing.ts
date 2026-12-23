/**
 * What the site answers for one request: which host it is, which language, and whether to render,
 * rewrite or redirect. Pure, so the whole table is tested (routing.test.ts); src/middleware.ts only
 * turns the decision into a response.
 *
 * One Next.js app, three public hosts. The apex is the marketing site; the docs answer on
 * docs.<apex> and the status page on status.<apex>, each served from the same build by rewriting
 * the path (the address bar keeps the short form). The old apex addresses forward permanently, so
 * links and search results that still carry /docs or /status keep working. Localhost and plain IPs
 * are left alone: there the docs stay under /docs.
 *
 * Languages follow the address mode (href.ts). An address without a prefix is negotiated: cookie,
 * country, Accept-Language, English.
 * - plain: the answer is rendered in place, for a page load and for a fetch alike, and an address with
 *   a language prefix goes to the one without it.
 * - prefixed: a prefix ("/tr/pricing") is taken off before the host rules run and put back on every
 *   redirect. A page load without one is redirected when the answer is not English; an address with a
 *   prefix is never redirected for language.
 */
import { negotiate, parseLocaleCookie, type LocaleSource } from "@basefyio/i18n";
import { localeForCountry } from "@basefyio/i18n/countries";
import { apexOf, isLocalHostname } from "../public-hosts.ts";
import { ADDRESS_MODE, isUnlocalizedPath, localePrefix, splitLocalePrefix, type AddressMode } from "./href.ts";
import { hasTranslation, isTranslatedPath, type HasTranslation } from "./translations.ts";

/** Request headers from the middleware to the renderer. A client's own copies are dropped. */
export const LOCALE_HEADER = "x-bf-locale";
export const LOCALE_SOURCE_HEADER = "x-bf-locale-source";
/** The language of the page's own text (contentLocaleOf): English inside a translated frame while a body has no translation. */
export const CONTENT_LOCALE_HEADER = "x-bf-content-locale";

/** "none": the language was not negotiated (an excluded page, a file that does not exist; in prefixed mode also a fetch from a page). */
export type SiteLocaleSource = LocaleSource | "none";

/** Names people try for docs pages that live under another section. */
export const DOCS_ALIASES: Record<string, string> = {
  "/embeddings": "/ai",
  "/vector": "/ai",
  "/pitr": "/backups",
  "/rest-api": "/api",
  "/connection": "/connect",
  "/backup": "/backups",
};

export interface RouteInput {
  /** x-forwarded-host or host, as sent (first entry, port included). */
  host: string;
  pathname: string;
  /** With its "?", or "". */
  search: string;
  method: string;
  cookie: string | null;
  acceptLanguage: string | null;
  /** The visitor's country, as the CDN sends it: "TR", "XX" (unknown), "T1" (Tor). For the language only. */
  country: string | null;
  /** Sec-Fetch-Dest. */
  fetchDest: string | null;
  /** The languages switched on for the site; `en` is always one of them. */
  enabled: ReadonlyArray<string>;
  /** Sections the docs host knows ("/data-engine", "/api", …); anything else forwards to the apex. */
  docsSections: ReadonlyArray<string>;
  translated?: HasTranslation;
  mode?: AddressMode;
}

export type RouteDecision =
  | { kind: "redirect"; status: 307 | 308; location: string; vary: boolean }
  | {
      kind: "render";
      /** The app path to render instead of the requested one, or null to leave the path alone. */
      rewrite: string | null;
      locale: string;
      source: SiteLocaleSource;
      /** The canonical address for the Link header (docs host only). */
      canonical?: string;
      vary: boolean;
    };

export function decideRoute(input: RouteInput): RouteDecision {
  const { pathname, search, enabled, docsSections, mode = ADDRESS_MODE } = input;
  const rawHost = input.host.split(",")[0].trim().toLowerCase();
  const host = rawHost.replace(/:\d+$/, "");
  if (!host) return { kind: "render", rewrite: null, locale: "en", source: "none", vary: false };

  const local = isLocalHostname(host);
  const origin = local ? `http://${rawHost}` : `https://${host}`;
  const { locale: prefixLocale, path } = splitLocalePrefix(pathname);
  const redirect = (status: 307 | 308, location: string, vary = false): RouteDecision => ({ kind: "redirect", status, location, vary });

  // Prefixes that have no page of their own: English, and for now (307, so links survive a change of
  // mode or of the enabled list) every prefix in plain mode, a language that is switched off, and
  // pages that exist in one language.
  if (prefixLocale === "en") return redirect(308, `${origin}${path}${search}`);
  if (prefixLocale && (mode === "plain" || !enabled.includes(prefixLocale) || isUnlocalizedPath(path))) return redirect(307, `${origin}${path}${search}`);

  const target = local ? { path } : hostTarget(host, path, prefixLocale ? localePrefix(prefixLocale, mode) : "", docsSections);
  if ("location" in target) return redirect(308, `${target.location}${search}`);

  const render = (locale: string, source: SiteLocaleSource, vary: boolean): RouteDecision => {
    const canonical =
      !local && host.startsWith("docs.")
        ? `${origin}${isTranslatedPath(target.path, locale, input.translated ?? hasTranslation) ? withPrefix(localePrefix(locale, mode), path) : path}`
        : undefined;
    return { kind: "render", rewrite: target.path === pathname ? null : target.path, locale, source, ...(canonical ? { canonical } : {}), vary };
  };

  if (prefixLocale) return render(prefixLocale, "prefix", false);
  if (isUnlocalizedPath(path)) return render("en", "none", false);

  const { locale, source } = negotiate({
    cookie: parseLocaleCookie(input.cookie),
    // Wins over Accept-Language, but only for a request that has one, as every browser's does. A crawler
    // sends none and gets English from any country: all languages share one address, and the English page
    // is the one to index.
    countryLocale: localeForCountry(input.country, enabled),
    acceptLanguage: input.acceptLanguage,
    enabled,
  });
  // With one language nothing depends on the headers, so nothing varies.
  const vary = enabled.length > 1;
  // Empty for every language in plain mode: the answer is rendered where it was asked for.
  const prefix = localePrefix(locale, mode);
  if (!prefix) return render(locale, source, vary);
  // Only a page load may be sent to another language. A fetch comes from a page that is already open (a
  // client-side navigation keeps the root layout, <html lang> included), so it gets what it asked for.
  if (!["GET", "HEAD"].includes(input.method) || input.fetchDest === "empty") return render("en", "none", vary);
  return redirect(307, `${origin}${withPrefix(prefix, path)}${search}`, vary);
}

function withPrefix(prefix: string, path: string): string {
  return prefix && path === "/" ? prefix : `${prefix}${path}`;
}

/** The rules of the three public hosts, for a path without its language prefix. */
function hostTarget(host: string, path: string, prefix: string, docsSections: ReadonlyArray<string>): { path: string } | { location: string } {
  const to = (h: string, p: string) => ({ location: `https://${h}${withPrefix(prefix, p)}` });
  const apex = apexOf(host);
  const inDocs = path === "/docs" || path.startsWith("/docs/");
  const withoutDocs = path.slice("/docs".length) || "/";

  if (host.startsWith("docs.")) {
    if (inDocs) return to(host, withoutDocs);
    const alias = Object.hasOwn(DOCS_ALIASES, path) ? DOCS_ALIASES[path] : undefined;
    if (alias) return to(host, alias);
    const known = path === "/" || docsSections.some((s) => path === s || path.startsWith(`${s}/`));
    if (!known) return to(apex, path);
    return { path: path === "/" ? "/docs" : `/docs${path}` };
  }

  if (host.startsWith("status.")) {
    if (path === "/") return { path: "/status" };
    if (path === "/status") return to(host, "/");
    return to(apex, path);
  }

  // The apex: the docs and the status page moved to hosts of their own.
  if (inDocs) return to(`docs.${apex}`, withoutDocs);
  if (path === "/status") return to(`status.${apex}`, "/");
  return { path };
}
