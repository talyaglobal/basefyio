/**
 * Language prefixes in addresses. English has none ("/pricing"), every other language has the
 * prefix of the registry ("/tr/pricing", "docs.<apex>/tr/auth"). Pure and safe in the browser.
 */
import { getLocale, localeForPrefix } from "@basefyio/i18n";
import { getDocsOrigin, getSiteUrl, getStatusOrigin } from "../public-hosts.ts";

/** Pages that exist in one language only: never redirected for language, never prefixed. */
const EXCLUDED = ["/design", "/kvkk"];

/** Images Next.js generates at the root under a name without an extension. */
const METADATA_IMAGE = /^\/(?:opengraph-image|twitter-image|apple-icon|icon)(?:-[a-z0-9]+)?$/;

/**
 * Paths that have no language: the excluded pages, files (a dot anywhere, the middleware matcher's
 * own rule), Next.js internals and the site's API. "/api" itself is a page, the REST API reference
 * on the docs host.
 */
export function isUnlocalizedPath(path: string): boolean {
  return (
    path.includes(".") ||
    path.startsWith("/api/") ||
    path.startsWith("/_next/") ||
    METADATA_IMAGE.test(path) ||
    EXCLUDED.some((p) => path === p || path.startsWith(`${p}/`))
  );
}

/** Splits "/tr/pricing" into its language and "/pricing". "/en/…" counts as a prefix too; nobody links to it. */
export function splitLocalePrefix(pathname: string): { locale: string | null; path: string } {
  const m = /^\/([^/]+)(\/.*)?$/.exec(pathname);
  const locale = m ? (m[1] === "en" ? "en" : localeForPrefix(m[1])) : undefined;
  return m && locale ? { locale, path: m[2] || "/" } : { locale: null, path: pathname };
}

/** "/tr" for Turkish, "" for English and for anything without a prefix of its own. */
export function localePrefix(locale: string): string {
  const prefix = getLocale(locale)?.prefix;
  return prefix ? `/${prefix}` : "";
}

/** Adds the prefix to "/path?query#hash", unless the path has no language or has a prefix already. */
function prefixTail(tail: string, prefix: string): string {
  const [, path, rest] = /^([^?#]*)([\s\S]*)$/.exec(tail) as RegExpExecArray;
  if (isUnlocalizedPath(path) || splitLocalePrefix(path).locale) return tail;
  return `${prefix}${path === "/" ? "" : path}${rest}`;
}

/** The address of a page in `locale`, from its absolute English address. For canonical, hreflang and the sitemap. */
export function localizeAbsoluteUrl(url: string, locale: string): string {
  const prefix = localePrefix(locale);
  const m = /^(https?:\/\/[^/?#]+)(.*)$/i.exec(url);
  if (!prefix || !m) return url;
  return m[1] + prefixTail(m[2].startsWith("/") ? m[2] : `/${m[2]}`, prefix);
}

/** The three origins this app answers on. */
function siteOrigins(): string[] {
  return [getSiteUrl(), getDocsOrigin(), getStatusOrigin()].filter((o): o is string => o !== null);
}

/**
 * The href for a reader of `locale`. Internal absolute paths and full addresses of our own three
 * hosts get the prefix; everything else (other sites, the dashboard, "#", "?", mailto:, files, the
 * API, the excluded pages, prefixed paths) comes back unchanged. For English nothing ever changes.
 */
export function localizeHref(href: string, locale: string): string {
  const prefix = localePrefix(locale);
  if (!prefix) return href;
  if (href.startsWith("/")) return href.startsWith("//") ? href : prefixTail(href, prefix);
  const own = siteOrigins().some((o) => href.startsWith(o) && /^(?:[/?#]|$)/.test(href.slice(o.length)));
  return own ? localizeAbsoluteUrl(href, locale) : href;
}
