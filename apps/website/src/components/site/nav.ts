import type { Translator } from "@/i18n/translator";
import type { GlyphName } from "@/ui/glyph";
import { docsUrl, getSiteUrl, statusUrl } from "@/lib/public-hosts";
import { getAppPortalUrl, getAppSignupUrl } from "@/lib/site-url";

/** The address of the basefyio source repository. */
export const GITHUB_URL = "https://github.com/talyaglobal/basefyio";


/** Where people reach the team (privacy, Enterprise, support). */
export const CONTACT_EMAIL = "support@talyasmart.com";

/** How a self-hosted install starts, inside a clone of the repository (README, home page). */
export const SELF_HOST_COMMAND = "scripts/install.sh";

type Catalog = typeof import("../../../messages/en/shell.json")["nav"];
/** A page the navigation names: its words are shell.nav.items.<key> in the catalog. */
export type NavKey = keyof Catalog["items"];
/** The keys whose catalog entry has a description as well as a label. */
type DescribedKey = { [K in NavKey]: Catalog["items"][K] extends { description: string } ? K : never }[NavKey];
/** A titled group of pages: shell.nav.groups.<id>. */
export type NavGroup = keyof Catalog["groups"];

/** One link, by message key. */
export interface NavEntry {
  key: NavKey;
  href: string;
  /** The key whose description is the line under the label in the menus and the mobile sheet. */
  describedBy?: DescribedKey;
  /** That line itself, where it is not a text to translate (the contact address). */
  detail?: string;
  /** The glyph drawn beside the label in the menus and the mobile sheet. */
  glyph?: GlyphName;
}

/** One link in the reader's language, as the components draw it. */
export interface NavItem {
  label: string;
  href: string;
  description?: string;
  glyph?: GlyphName;
}

/** The whole navigation: of message keys (siteNav), or of text (translateNav). */
export interface SiteNav<Item = NavEntry> {
  home: string;
  /** Product menu: two groups of capabilities, the Explore list and the footer strip link. */
  product: { platform: Item[]; more: Item[]; explore: Item[]; limits: Item };
  /** Developers menu: the Build and Run columns, then Learn. */
  developers: { build: Item[]; run: Item[]; learn: Item[] };
  /** Company menu: About, Blog, Careers, Contact. */
  company: Item[];
  pricing: Item;
  docs: Item;
  github: Item;
  /** The Careers item (also inside `company`), so callers can find it to label it "Hiring". */
  careers: Item;
  signIn: Item;
  start: Item;
  dashboard: Item;
  changelog: string;
  status: string;
  /** The five footer columns; the footer adds Send feedback, the regional notice and cookie settings. */
  footer: Array<{ group: NavGroup; items: Item[] }>;
}

/**
 * Every link of the header, the menus, the mobile sheet and the footer, in one place. It holds
 * addresses and message keys, no text: translateNav() turns it into labels.
 *
 * `onApex` is false on the docs and status hosts: there a path such as "/" is rewritten to the
 * docs or status home by the middleware, so links to the main site are written out in full.
 */
export function siteNav(onApex = true): SiteNav {
  const site = onApex ? "" : getSiteUrl();
  const apex = (path: string) => `${site}${path}`;
  const app = getAppPortalUrl();
  const changelog = apex("/changelog");
  const status = statusUrl();

  // Product
  const database = item("database", docsUrl("/docs/connect"), "database");
  const auth = item("auth", docsUrl("/docs/auth"), "auth");
  const storage = item("storage", docsUrl("/docs/storage"), "storage");
  const realtime = item("realtime", docsUrl("/docs/realtime"), "realtime");
  const functions = item("functions", docsUrl("/docs/functions"), "functions");
  const documents = item("documents", docsUrl("/docs/document-stores"), "documents");
  const vectors = item("vectors", docsUrl("/docs/ai"), "vectors");
  const flows = item("flows", docsUrl("/docs/flows"), "flows");
  const backups = item("backups", docsUrl("/docs/backups"), "backups");

  // Resources
  const compare = item("compare", apex("/compare"), "compare");
  const useCases = item("useCases", apex("/use-cases"), "use-cases");
  const integrations = item("integrations", apex("/integrations"), "integrations");
  const guides = item("guides", apex("/guides"), "guides");
  const glossary = item("glossary", apex("/learn"), "learn");

  // Developers
  const docs = item("docs", docsUrl(), "docs");
  const restApi = item("restApi", docsUrl("/docs/api"), "rest-api");
  const sdk = item("sdk", docsUrl("/docs/sdk"), "sdk");
  const cli = item("cli", docsUrl("/docs/cli"), "cli");
  const mcp = item("mcp", docsUrl("/docs/mcp"), "mcp");
  const selfHosting = item("selfHosting", docsUrl("/docs/self-hosting"), "self-hosting");
  const statusItem = item("status", status, "status");
  const changelogItem = item("changelog", changelog, "changelog");
  const github: NavEntry = { key: "github", href: GITHUB_URL, describedBy: "github" };

  // Company
  const about = item("about", apex("/about"), "about");
  const blog = item("blog", apex("/blog"), "blog");
  const careers = item("careers", apex("/careers"), "careers");
  const contact: NavEntry = { key: "contact", href: `mailto:${CONTACT_EMAIL}`, glyph: "contact", detail: CONTACT_EMAIL };
  const pricing = item("pricing", apex("/pricing"), "pricing");

  return {
    home: apex("/"),
    product: {
      platform: [database, auth, storage, realtime],
      more: [functions, documents, vectors, flows, backups],
      explore: [compare, useCases, integrations],
      limits: { key: "limits", href: apex("/pricing#limits") },
    },
    developers: {
      build: [docs, restApi, sdk, cli, mcp],
      run: [selfHosting, statusItem, changelogItem, github],
      learn: [guides, glossary],
    },
    company: [about, blog, careers, contact],
    pricing,
    docs: { key: "docs", href: docsUrl() },
    github,
    careers,
    signIn: { key: "signIn", href: `${app}/login` },
    start: { key: "start", href: getAppSignupUrl() },
    dashboard: { key: "dashboard", href: `${app}/dashboard` },
    changelog,
    status,
    footer: [
      { group: "product", items: [pricing, database, auth, storage, realtime, functions, documents, vectors, flows, backups].map(plain) },
      {
        group: "developers",
        items: [docs, restApi, sdk, cli, mcp, selfHosting, changelogItem, statusItem, github].map(plain),
      },
      { group: "resources", items: [compare, useCases, integrations, guides, glossary].map(plain) },
      { group: "company", items: [about, blog, careers, contact].map(plain) },
      {
        group: "legal",
        items: [
          { key: "privacy", href: apex("/privacy") },
          { key: "terms", href: apex("/terms") },
          { key: "kvkk", href: apex("/kvkk") },
          { key: "subprocessors", href: apex("/subprocessors") },
        ],
      },
    ],
  };
}

function item(key: DescribedKey, href: string, glyph: GlyphName): NavEntry {
  return { key, href, glyph, describedBy: key };
}

/** The footer lists names only. */
function plain({ key, href }: NavEntry): NavEntry {
  return { key, href };
}

/** The navigation in the language of `t`, a translator of "shell.nav". */
export function translateNav(nav: SiteNav, t: Translator<"shell.nav">): SiteNav<NavItem> {
  const one = ({ key, href, glyph, describedBy, detail }: NavEntry): NavItem => ({
    label: t(`items.${key}.label`),
    href,
    ...(glyph ? { glyph } : {}),
    ...(describedBy ? { description: t(`items.${describedBy}.description`) } : detail ? { description: detail } : {}),
  });
  const all = (entries: NavEntry[]) => entries.map(one);
  const { product, developers } = nav;
  return {
    ...nav,
    product: { platform: all(product.platform), more: all(product.more), explore: all(product.explore), limits: one(product.limits) },
    developers: { build: all(developers.build), run: all(developers.run), learn: all(developers.learn) },
    company: all(nav.company),
    pricing: one(nav.pricing),
    docs: one(nav.docs),
    github: one(nav.github),
    careers: one(nav.careers),
    signIn: one(nav.signIn),
    start: one(nav.start),
    dashboard: one(nav.dashboard),
    footer: nav.footer.map(({ group, items }) => ({ group, items: all(items) })),
  };
}
