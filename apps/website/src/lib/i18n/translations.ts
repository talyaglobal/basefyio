/**
 * Which pages with a long text of their own exist in which language. Pure: the middleware, the metadata,
 * the sitemap and the structured data all ask here, so they cannot disagree. Server only: the list names every page.
 */
import { DEFAULT_LOCALE, PSEUDO_LOCALE } from "@basefyio/i18n";
import { TRANSLATED } from "./translated.generated.ts";

export type ContentKind =
  | "blog"
  | "changelog"
  | "docs"
  | "compare"
  | "guides"
  | "learn"
  | "integrations"
  | "use-cases"
  | "careers"
  | "legal";

/** Long pages whose text is in the message catalogs, so the generated pseudo-locale has them as well. */
const FROM_CATALOGS = new Set(["legal/privacy", "legal/terms", "legal/subprocessors", "legal/careers-privacy", "guides/best-backend-database-for-startups"]);

/**
 * True when this page's body is translated (translated.generated.ts, written from the files that exist). While it
 * is false a reader of another language gets the English body in the localized frame, the canonical is the English
 * address, and the page has no hreflang entry and no sitemap entry of its own.
 */
export function hasTranslation(kind: ContentKind, slug: string, locale: string): boolean {
  if (locale === DEFAULT_LOCALE) return true;
  if (locale === PSEUDO_LOCALE.code) return FROM_CATALOGS.has(`${kind}/${slug}`);
  const pages = TRANSLATED[kind];
  return pages !== undefined && Object.hasOwn(pages, slug) && pages[slug].includes(locale);
}

/** True when at least one page of the kind is translated into `locale`: asking for more would be in vain. */
export function hasTranslations(kind: ContentKind, locale: string): boolean {
  return Object.values(TRANSLATED[kind] ?? {}).some((locales) => locales.includes(locale));
}

export type HasTranslation = typeof hasTranslation;

/** The legal texts, by address. Listed first: "/careers/privacy" is one of them, not a job posting. */
const LEGAL: Record<string, string> = {
  "/privacy": "privacy",
  "/terms": "terms",
  "/subprocessors": "subprocessors",
  "/careers/privacy": "careers-privacy",
};

/**
 * The page with a body of its own behind an app path without a language prefix ("/blog/x",
 * "/docs/auth", "/terms"), or null for marketing and index pages, which follow the catalogs.
 * A job posting and its apply page are one piece of content.
 */
export function contentOf(path: string): { kind: ContentKind; slug: string } | null {
  if (path === "/docs") return { kind: "docs", slug: "index" };
  if (Object.hasOwn(LEGAL, path)) return { kind: "legal", slug: LEGAL[path] };
  const posting = /^\/careers\/([^/]+)(?:\/apply)?$/.exec(path);
  if (posting) return { kind: "careers", slug: posting[1] };
  const m = /^\/(blog|changelog|docs|compare|guides|learn|integrations|use-cases)\/([^/]+)$/.exec(path);
  return m ? { kind: m[1] as ContentKind, slug: m[2] } : null;
}

/** True when the page at this app path is offered in `locale`. Everything without a body of its own follows the catalogs. */
export function isTranslatedPath(path: string, locale: string, has: HasTranslation = hasTranslation): boolean {
  const content = contentOf(path);
  return content ? has(content.kind, content.slug, locale) : true;
}

/**
 * The language of the page's own text, and with it of its <head> and JSON-LD: `locale` where the page
 * is offered in it, English otherwise, while the frame around it follows the reader.
 */
export function contentLocaleOf(path: string, locale: string, has: HasTranslation = hasTranslation): string {
  return isTranslatedPath(path, locale, has) ? locale : DEFAULT_LOCALE;
}
