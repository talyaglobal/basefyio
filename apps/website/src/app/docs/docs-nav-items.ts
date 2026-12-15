// The docs page list in the shape the rest of the site has always read: the middleware (which
// sections the docs host knows), the sitemap, the llms.txt map and /api/docs-nav, which the
// dashboard's Docs menu mirrors. It is derived from the docs tree (content/docs + meta.json →
// src/lib/docs/manifest.json): add a page there and it appears in every docs surface.
import { DOCS_PAGES } from "@/lib/docs/tree";

export interface DocsNavItem {
  href: string;
  label: string;
  /** Stable icon key; each surface maps it to its own icon set. */
  icon: string;
  /** Extra terms the docs search should match for this page. */
  keywords?: string[];
}

export const DOCS_NAV_ITEMS: DocsNavItem[] = DOCS_PAGES.map((p) => ({
  href: p.href,
  label: p.nav,
  icon: p.icon,
  keywords: p.keywords,
}));
