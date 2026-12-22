import type { Metadata } from "next";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { clampDescription, RSS_ALTERNATE } from "./seo/metadata";
import { ogLocale, SITE } from "./seo/site";
import { pageAddresses } from "./i18n/alternates";
import { getSiteLocale } from "./i18n/server";
import { apexOf, isLocalHostname, stripDocsPrefix } from "./public-hosts";

/**
 * The address a page is served at. Docs pages live on docs.<apex> in production
 * (/docs/api is answered with a redirect to docs.<apex>/api), so their canonical
 * and Open Graph URL must be that host, the same one the sitemap lists. Anything
 * else, and any local host, stays on the request origin.
 */
function canonicalFor(base: string, path: string): string {
  const isDocs = path === "/docs" || path.startsWith("/docs/");
  if (!isDocs) return `${base}${path}`;
  try {
    const url = new URL(base);
    if (isLocalHostname(url.host)) return `${base}${path}`;
    return `${url.protocol}//docs.${apexOf(url.hostname)}${stripDocsPrefix(path)}`;
  } catch {
    return `${base}${path}`;
  }
}

/**
 * Resolves `alternates.canonical` and `openGraph.url` to the real request origin
 * (e.g. https://basefyio.com vs http://localhost:3002).
 *
 * Kept for the existing static pages (home, docs). New content pages should
 * prefer {@link import("./seo/metadata").buildMetadata} which produces the full
 * SEO surface from a single input.
 */
export async function withAbsoluteSiteUrls(
  pathname: string,
  meta: Metadata,
): Promise<Metadata> {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const { locale, enabled } = await getSiteLocale();
  const { canonical: absolute, languages, contentLocale } = pageAddresses({ url: canonicalFor(base, path), path, locale, enabled });

  // A page-level openGraph replaces the layout's whole object, so type and image are set here too.
  const image = `${base}${SITE.defaultOgImage}`;
  return {
    ...meta,
    description: typeof meta.description === "string" ? clampDescription(meta.description) : meta.description,
    alternates: {
      types: RSS_ALTERNATE,
      ...meta.alternates,
      canonical: absolute,
      ...(languages ? { languages } : {}),
    },
    openGraph: {
      type: "website",
      siteName: SITE.name,
      // English pages have never named their locale here; it is the default of og:locale.
      ...(contentLocale === "en" ? {} : { locale: ogLocale(contentLocale) }),
      images: [{ url: image }],
      ...meta.openGraph,
      url: absolute,
    },
    twitter: {
      card: "summary_large_image",
      images: [image],
      ...meta.twitter,
    },
  };
}
