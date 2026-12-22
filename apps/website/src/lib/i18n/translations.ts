/**
 * Which long-form pages exist in which language. Pure: the middleware, the metadata, the sitemap
 * and the structured data all ask here, so they cannot disagree.
 */
import { DEFAULT_LOCALE } from "@basefyio/i18n";

export type ContentKind = "blog" | "changelog" | "docs";

/**
 * True when this post, release or docs page has a translated body. While it is false the prefixed
 * address shows the English body in the localized frame, its canonical is the English address, and
 * it has no hreflang entry and no sitemap entry of its own. No long-form content is translated yet.
 */
export function hasTranslation(kind: ContentKind, slug: string, locale: string): boolean {
  void kind;
  void slug;
  return locale === DEFAULT_LOCALE;
}

export type HasTranslation = typeof hasTranslation;

/** The long-form page behind an app path without a language prefix ("/blog/x", "/docs/auth"), or null for any other page. */
export function contentOf(path: string): { kind: ContentKind; slug: string } | null {
  if (path === "/docs") return { kind: "docs", slug: "index" };
  const m = /^\/(blog|changelog|docs)\/([^/]+)$/.exec(path);
  return m ? { kind: m[1] as ContentKind, slug: m[2] } : null;
}

/** True when the page at this app path is offered in `locale`. Everything that is not long-form content follows the catalogs. */
export function isTranslatedPath(path: string, locale: string, has: HasTranslation = hasTranslation): boolean {
  const content = contentOf(path);
  return content ? has(content.kind, content.slug, locale) : true;
}
