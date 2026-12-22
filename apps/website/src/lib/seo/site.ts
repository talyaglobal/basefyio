import { getLocale } from "@basefyio/i18n";

/**
 * Single source of truth for site-wide SEO defaults.
 *
 * Everything that needs the brand name, default copy, social handles, or the
 * canonical keyword set should import from here so metadata, JSON-LD, RSS, and
 * the sitemap never drift out of sync.
 */
export const SITE = {
  name: "basefyio",
  /** Used by RSS <copyright> and JSON-LD publisher. */
  legalName: "basefyio",
  /** og:locale of the English pages; ogLocale() gives the one of any language. */
  locale: "en_US",
  /** The source language. JSON-LD inLanguage starts from it and localizeSchema() changes it. */
  lang: "en",
  twitter: "@basefyio",
  defaultTitle:
    "basefyio — Backend-as-a-Service & REST API for Developers",
  defaultDescription:
    "basefyio: hosted SQL database, auth, storage and an auto-generated REST API for developers, with a JavaScript SDK and a CLI.",
  /** Path (relative to site root) of the default social share image. */
  defaultOgImage: "/og-image.png",
  keywords: [
    "basefyio",
    "backend as a service",
    "BaaS",
    "developer backend",
    "Database API",
    "REST API",
    "JavaScript SDK",
    "TypeScript SDK",
    "authentication API",
    "hosted database",
    "REST API",
    "hosted database",
    "no-code backend",
    "CLI database",
  ],
} as const;

/** Default author shown on blog posts that omit an explicit author. */
export const DEFAULT_AUTHOR = "basefyio Team";

/** og:locale of a page whose text is in `locale`. */
export function ogLocale(locale: string): string {
  return getLocale(locale)?.og ?? SITE.locale;
}
