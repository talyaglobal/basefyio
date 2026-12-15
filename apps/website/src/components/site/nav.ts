import { docsUrl, getSiteUrl, statusUrl } from "@/lib/public-hosts";
import { getAppPortalUrl, getAppSignupUrl } from "@/lib/site-url";

/** The address of the basefyio source repository. */
export const GITHUB_URL = "https://github.com/talyaglobal/basefyio";

/** The hosted region, as the platform names it (one region today). */
export const REGION_LINE = "eu-central (Falkenstein, Germany)";

/** Where people reach the team (privacy, Enterprise, support). */
export const CONTACT_EMAIL = "support@talyasmart.com";

export interface NavItem {
  label: string;
  href: string;
  /** One line under the label in the Product menu. */
  description?: string;
}

export interface SiteNav {
  home: string;
  product: { platform: NavItem[]; more: NavItem[] };
  main: NavItem[];
  signIn: NavItem;
  start: NavItem;
  dashboard: NavItem;
  footer: Array<{ title: string; items: NavItem[] }>;
  changelog: string;
}

/**
 * Every link of the header and the footer, in one place.
 *
 * `onApex` is false on the docs and status hosts: there a path such as "/" is rewritten to the
 * docs or status home by the middleware, so links to the main site are written out in full.
 */
export function siteNav(onApex = true): SiteNav {
  const site = onApex ? "" : getSiteUrl();
  const apex = (path: string) => `${site}${path}`;
  const app = getAppPortalUrl();

  const platform: NavItem[] = [
    { label: "Database", href: docsUrl("/docs/connect"), description: "Its own SQL database and login role for each project" },
    { label: "Documents", href: docsUrl("/docs/document-stores"), description: "Collections of JSON documents next to your tables" },
    { label: "Auth", href: docsUrl("/docs/auth"), description: "Sign-in for the users of your app" },
    { label: "Storage", href: docsUrl("/docs/storage"), description: "Buckets, signed URLs and image transformations" },
    { label: "Realtime", href: docsUrl("/docs/realtime"), description: "Database changes, broadcast and presence" },
    { label: "AI and vectors", href: docsUrl("/docs/ai"), description: "Embeddings and vector search in your database" },
    { label: "Flows", href: docsUrl("/docs/flows"), description: "Scheduled and webhook-triggered runs" },
  ];
  const more: NavItem[] = [
    { label: "Compare", href: apex("/compare"), description: "basefyio next to other backend platforms" },
    { label: "Use cases", href: apex("/use-cases"), description: "What teams build, by kind of application" },
    { label: "Integrations", href: apex("/integrations"), description: "Setup guides per framework" },
    { label: "Guides", href: apex("/guides"), description: "Longer walk-throughs and decisions" },
    { label: "Learn", href: apex("/learn"), description: "A glossary of backend and database terms" },
  ];
  const changelog = `${app}/changelog`;

  return {
    home: apex("/"),
    product: { platform, more },
    main: [
      { label: "Docs", href: docsUrl() },
      { label: "Pricing", href: apex("/pricing") },
      { label: "Changelog", href: changelog },
      { label: "Blog", href: apex("/blog") },
    ],
    signIn: { label: "Sign in", href: `${app}/login` },
    start: { label: "Start a project", href: getAppSignupUrl() },
    dashboard: { label: "Open dashboard", href: `${app}/dashboard` },
    changelog,
    footer: [
      {
        title: "Product",
        items: [
          { label: "Pricing", href: apex("/pricing") },
          { label: "Changelog", href: changelog },
          { label: "Status", href: statusUrl() },
          { label: "Compare", href: apex("/compare") },
          { label: "Use cases", href: apex("/use-cases") },
          { label: "Integrations", href: apex("/integrations") },
        ],
      },
      {
        title: "Developers",
        items: [
          { label: "Docs", href: docsUrl() },
          { label: "REST API", href: docsUrl("/docs/api") },
          { label: "JavaScript SDK", href: docsUrl("/docs/sdk") },
          { label: "CLI", href: docsUrl("/docs/cli") },
          { label: "MCP", href: docsUrl("/docs/mcp") },
          { label: "Self-hosting", href: docsUrl("/docs/self-hosting") },
          { label: "GitHub", href: GITHUB_URL },
        ],
      },
      {
        title: "Company",
        items: [
          { label: "About", href: apex("/about") },
          { label: "Blog", href: apex("/blog") },
          { label: "Guides", href: apex("/guides") },
          { label: "Learn", href: apex("/learn") },
          { label: "Contact", href: `mailto:${CONTACT_EMAIL}` },
        ],
      },
      {
        title: "Legal",
        items: [
          { label: "Privacy", href: apex("/privacy") },
          { label: "Terms", href: apex("/terms") },
        ],
      },
    ],
  };
}
