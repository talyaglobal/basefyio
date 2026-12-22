import type { GlyphName } from "@/ui/glyph";
import { docsUrl, getSiteUrl, statusUrl } from "@/lib/public-hosts";
import { getAppPortalUrl, getAppSignupUrl } from "@/lib/site-url";

/** The address of the basefyio source repository. */
export const GITHUB_URL = "https://github.com/talyaglobal/basefyio";


/** Where people reach the team (privacy, Enterprise, support). */
export const CONTACT_EMAIL = "support@talyasmart.com";

/** How a self-hosted install starts, inside a clone of the repository (README, home page). */
export const SELF_HOST_COMMAND = "scripts/install.sh";

export interface NavItem {
  label: string;
  href: string;
  /** One line under the label in the menus and the mobile sheet. */
  description?: string;
  /** The glyph drawn beside the label in the menus and the mobile sheet. */
  glyph?: GlyphName;
}

export interface SiteNav {
  home: string;
  /** Product menu: two groups of capabilities, the Explore list and the footer strip link. */
  product: { platform: NavItem[]; more: NavItem[]; explore: NavItem[]; limits: NavItem };
  /** Developers menu: the Build and Run columns, then Learn. */
  developers: { build: NavItem[]; run: NavItem[]; learn: NavItem[] };
  /** Company menu: About, Blog, Careers, Contact. */
  company: NavItem[];
  pricing: NavItem;
  docs: NavItem;
  github: NavItem;
  /** The Careers item (also inside `company`), so callers can find it to label it "Hiring". */
  careers: NavItem;
  signIn: NavItem;
  start: NavItem;
  dashboard: NavItem;
  changelog: string;
  status: string;
  /** The five footer columns; the footer adds Send feedback, the regional notice and cookie settings. */
  footer: Array<{ title: string; items: NavItem[] }>;
}

/**
 * Every link of the header, the menus, the mobile sheet and the footer, in one place.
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
  const database = item("Database", docsUrl("/docs/connect"), "database", "Its own SQL database per project");
  const auth = item("Auth", docsUrl("/docs/auth"), "auth", "Sign-in for the users of your app");
  const storage = item("Storage", docsUrl("/docs/storage"), "storage", "Buckets, folders and signed URLs");
  const realtime = item("Realtime", docsUrl("/docs/realtime"), "realtime", "Row changes, broadcast, presence");
  const functions = item("Functions", docsUrl("/docs/functions"), "functions", "Your own TypeScript on the server");
  const documents = item("Document stores", docsUrl("/docs/document-stores"), "documents", "Collections of JSON documents");
  const vectors = item("AI and vectors", docsUrl("/docs/ai"), "vectors", "Embeddings and vector search");
  const flows = item("Flows", docsUrl("/docs/flows"), "flows", "Scheduled and webhook runs");
  const backups = item("Backups", docsUrl("/docs/backups"), "backups", "Nightly backups, kept for 14 days");

  // Resources
  const compare = item("Compare", apex("/compare"), "compare", "basefyio next to other backend platforms");
  const useCases = item("Use cases", apex("/use-cases"), "use-cases", "What teams build, by kind of application");
  const integrations = item("Integrations", apex("/integrations"), "integrations", "Setup guides per framework");
  const guides = item("Guides", apex("/guides"), "guides", "Longer walk-throughs and decisions");
  const glossary = item("Glossary", apex("/learn"), "learn", "Backend and database terms");

  // Developers
  const docs = item("Docs", docsUrl(), "docs", "Guides and reference for every part");
  const restApi = item("REST API", docsUrl("/docs/api"), "rest-api", "Query your tables over HTTP");
  const sdk = item("JavaScript SDK", docsUrl("/docs/sdk"), "sdk", "basefyio-js, and the other clients");
  const cli = item("CLI", docsUrl("/docs/cli"), "cli", "Projects, migrations and types");
  const mcp = item("MCP server", docsUrl("/docs/mcp"), "mcp", "Connect an AI agent with a token");
  const selfHosting = item("Self-hosting", docsUrl("/docs/self-hosting"), "self-hosting", "Run it on your own servers");
  const statusItem = item("Status", status, "status", "Live checks and availability");
  const changelogItem = item("Changelog", changelog, "changelog", "Every release, with its notes");
  const github: NavItem = { label: "GitHub", href: GITHUB_URL, description: "The source, issues and releases" };

  // Company
  const about = item("About", apex("/about"), "about", "Who builds basefyio, and how");
  const blog = item("Blog", apex("/blog"), "blog", "Releases, decisions and notes");
  const careers = item("Careers", apex("/careers"), "careers", "Open roles and how we hire");
  const contact = item("Contact", `mailto:${CONTACT_EMAIL}`, "contact", CONTACT_EMAIL);
  const pricing = item("Pricing", apex("/pricing"), "pricing", "Plans, limits and usage rates");

  return {
    home: apex("/"),
    product: {
      platform: [database, auth, storage, realtime],
      more: [functions, documents, vectors, flows, backups],
      explore: [compare, useCases, integrations],
      limits: { label: "Every capability and its limits", href: apex("/pricing#limits") },
    },
    developers: {
      build: [docs, restApi, sdk, cli, mcp],
      run: [selfHosting, statusItem, changelogItem, github],
      learn: [guides, glossary],
    },
    company: [about, blog, careers, contact],
    pricing,
    docs: { label: "Docs", href: docsUrl() },
    github,
    careers,
    signIn: { label: "Sign in", href: `${app}/login` },
    start: { label: "Start a project", href: getAppSignupUrl() },
    dashboard: { label: "Dashboard", href: `${app}/dashboard` },
    changelog,
    status,
    footer: [
      { title: "Product", items: [pricing, database, auth, storage, realtime, functions, documents, vectors, flows, backups].map(plain) },
      {
        title: "Developers",
        items: [docs, restApi, sdk, cli, mcp, selfHosting, changelogItem, statusItem, github].map(plain),
      },
      { title: "Resources", items: [compare, useCases, integrations, guides, glossary].map(plain) },
      { title: "Company", items: [about, blog, careers, contact].map(plain) },
      {
        title: "Legal",
        items: [
          { label: "Privacy", href: apex("/privacy") },
          { label: "Terms", href: apex("/terms") },
          { label: "KVKK notice", href: apex("/kvkk") },
          { label: "Sub-processors", href: apex("/subprocessors") },
        ],
      },
    ],
  };
}

function item(label: string, href: string, glyph: GlyphName, description: string): NavItem {
  return { label, href, glyph, description };
}

/** The footer lists names only. */
function plain(entry: NavItem): NavItem {
  return { label: entry.label, href: entry.href };
}
