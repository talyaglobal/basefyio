import manifest from "./manifest.json";

/*
 * The docs tree, read from the generated manifest (scripts/docs-manifest.mjs builds it from
 * content/docs), in English. Pure data, no file access: the middleware and the sitemap import it. The browser
 * gets the smaller tree of nav.ts, in the reader's language.
 */

export type DocsAppliesTo = "Hosted" | "Self-hosted" | "Hosted and self-hosted";

export interface DocsPage {
  /** File name without .mdx; "index" is the docs home. */
  slug: string;
  /** App-router path: "/docs" or "/docs/<slug>". */
  href: string;
  /** The <title> of the page (the layout adds "| basefyio Docs"). */
  title: string;
  /** The page's h1. */
  heading: string;
  description: string;
  /** Label in the sidebar, the search and the dashboard's Docs menu. */
  nav: string;
  icon: string;
  keywords: string[];
  appliesTo: DocsAppliesTo;
  since?: string;
  /** ISO day the page last changed. */
  updated: string;
  group: string;
  tab: string;
}

export interface DocsGroup {
  title: string;
  pages: DocsPage[];
}

export interface DocsTab {
  id: string;
  label: string;
  groups: DocsGroup[];
  /** Where the tab link goes: its first page. */
  href: string;
}

type RawPage = Omit<DocsPage, "slug" | "href" | "group" | "tab" | "appliesTo"> & { appliesTo: string };

const RAW_PAGES = manifest.pages as Record<string, RawPage>;

export const docsHref = (slug: string): string => (slug === "index" ? "/docs" : `/docs/${slug}`);

export const DOCS_TABS: DocsTab[] = manifest.tabs.map((tab) => {
  const groups = tab.groups.map((g) => ({
    title: g.title,
    pages: g.pages.map((slug) => {
      const raw = RAW_PAGES[slug];
      return { ...raw, appliesTo: raw.appliesTo as DocsAppliesTo, slug, href: docsHref(slug), group: g.title, tab: tab.id };
    }),
  }));
  return { id: tab.id, label: tab.label, groups, href: groups[0].pages[0].href };
});

/** The key of a tab or a group in the `docs.tree` messages: "AI and vectors" is `aiAndVectors`. */
export function treeKey(title: string): string {
  return title.toLowerCase().replace(/[-\s]+(\w)/g, (_m, letter: string) => letter.toUpperCase());
}

/** Every page in tree order. */
export const DOCS_PAGES: DocsPage[] = DOCS_TABS.flatMap((t) => t.groups.flatMap((g) => g.pages));

export function docsPageBySlug(slug: string): DocsPage | undefined {
  return DOCS_PAGES.find((p) => p.slug === slug);
}

export function docsPageByHref(href: string): DocsPage | undefined {
  return DOCS_PAGES.find((p) => p.href === href);
}

/** The pages before and after, in tree order across tabs. */
export function docsNeighbours(slug: string): { previous?: DocsPage; next?: DocsPage } {
  const i = DOCS_PAGES.findIndex((p) => p.slug === slug);
  if (i < 0) return {};
  return { previous: DOCS_PAGES[i - 1], next: DOCS_PAGES[i + 1] };
}

/** App-router path of a page's Markdown twin: /docs/auth.md, and /docs/index.md for the home. */
export function docsMarkdownHref(slug: string): string {
  return `/docs/${slug}.md`;
}
