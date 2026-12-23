import type { Metadata } from "next";
import { SkipLink } from "@/ui/skip-link";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { siteNav } from "@/components/site/nav";
import { DocsBar } from "@/components/docs/docs-bar";
import { DocsSidebar } from "@/components/docs/docs-sidebar";
import { getDocsOrigin, statusUrl } from "@/lib/public-hosts";

const docsDescription =
  "basefyio documentation: its own SQL database per project, NoSQL data engine, authentication, storage, REST API, SDK, CLI, and self-hosting guides.";

export const metadata: Metadata = {
  title: {
    template: "%s | basefyio Docs",
    default: "Documentation | basefyio Docs",
  },
  description: docsDescription,
  openGraph: {
    title: "Documentation | basefyio Docs",
    description: docsDescription,
  },
};

/**
 * The docs frame: the site's one header and footer; between them the docs bar (Guides,
 * Reference, Self-hosting, Changelog, Status, search), the page tree on the left (248px, from lg)
 * and the page. Each page draws its own text column and "On this page" rail.
 * On docs.<apex> links to the main site are absolute (the middleware rewrites "/" to the docs).
 */
export default function DocsLayout({ children }: { children: React.ReactNode }) {
  const onApex = getDocsOrigin() === null;
  const nav = siteNav(onApex);

  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <SiteHeader onApex={onApex} wide />
      <DocsBar changelogUrl={nav.changelog} statusUrl={statusUrl()} />

      <div className="mx-auto flex w-full max-w-[88rem] flex-1 px-6">
        <aside data-docs-scroll className="sticky top-[6.5rem] hidden h-[calc(100vh-6.5rem)] w-[248px] shrink-0 overflow-y-auto border-r border-border py-6 pr-4 lg:block print:hidden">
          <DocsSidebar />
        </aside>
        <main id="main" className="min-w-0 flex-1 lg:pl-10">
          {children}
        </main>
      </div>

      <div className="print:hidden">
        <SiteFooter onApex={onApex} />
      </div>
    </div>
  );
}
