import type { Metadata } from "next";
import { SkipLink } from "@/ui/skip-link";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { getDocsOrigin } from "@/lib/public-hosts";
import { DocsNav } from "./docs-nav";
import { DocsSearch } from "./docs-search";
import { DocsMobileNav } from "./docs-mobile-nav";
import { DocsCopyButtons } from "./docs-copy-buttons";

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
 * The docs use the site's one header and footer; between them the sidebar (search and the page
 * list) and the article. Below md the sidebar opens from the bar under the header.
 * On docs.<apex> links to the main site are absolute (the middleware rewrites "/" to the docs).
 */
export default function DocsLayout({ children }: { children: React.ReactNode }) {
  const onApex = getDocsOrigin() === null;

  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <SiteHeader onApex={onApex} />

      <div className="border-b border-border md:hidden">
        <div className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-6">
          <DocsMobileNav />
          <span className="text-body font-medium text-foreground">Documentation</span>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-6xl flex-1 px-6">
        <aside className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-56 shrink-0 overflow-y-auto border-r border-border py-8 pr-6 md:block">
          <DocsSearch />
          <DocsNav />
        </aside>

        <main id="main" className="min-w-0 flex-1 py-8 pl-0 md:pl-8">
          <article
            className="prose prose-neutral max-w-none dark:prose-invert
            [&_h1]:mb-4 [&_h1]:text-doc-h1 [&_h1]:font-semibold
            [&_h2]:mt-12 [&_h2]:mb-4 [&_h2]:border-b [&_h2]:pb-2 [&_h2]:text-doc-h2 [&_h2]:font-semibold [&_h2]:border-border
            [&_h3]:mt-8 [&_h3]:mb-3 [&_h3]:text-doc-h3 [&_h3]:font-semibold
            [&_p]:mb-4 [&_p]:leading-7 [&_p]:text-muted-foreground
            [&_code]:rounded [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-body [&_code]:text-foreground
            [&_pre]:mb-6 [&_pre]:overflow-x-auto [&_pre]:rounded-[8px] [&_pre]:border [&_pre]:border-border [&_pre]:bg-subtle [&_pre]:p-4
            [&_pre_code]:bg-transparent [&_pre_code]:p-0
            [&_table]:mb-6 [&_table]:block [&_table]:w-full [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:text-body
            [&_th]:border-b [&_th]:border-border [&_th]:p-3 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground
            [&_td]:border-b [&_td]:border-border [&_td]:p-3 [&_td]:text-muted-foreground
            [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:text-muted-foreground
            [&_li]:mb-1
            [&_a]:text-link [&_a]:underline [&_a]:underline-offset-2
            [&_hr]:my-8 [&_hr]:border-border
          "
          >
            {children}
          </article>
          <DocsCopyButtons />
        </main>
      </div>

      <SiteFooter onApex={onApex} />
    </div>
  );
}
