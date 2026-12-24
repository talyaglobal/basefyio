import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import { SkipLink } from "@/ui/skip-link";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { siteNav } from "@/components/site/nav";
import { DocsBar } from "@/components/docs/docs-bar";
import { DocsSidebar } from "@/components/docs/docs-sidebar";
import { DocsTreeProvider } from "@/components/docs/docs-tree-context";
import { docsNavTree } from "@/lib/docs/nav";
import { getDocsOrigin, statusUrl } from "@/lib/public-hosts";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getHeadTranslations("docs.meta");
  const title = t("title", { page: t("documentation") });
  const description = t("description");
  return {
    title: {
      template: t("title", { page: "%s" }),
      default: title,
    },
    description,
    openGraph: { title, description },
  };
}

/**
 * The docs frame: the site's one header and footer; between them the docs bar (Guides,
 * Reference, Self-hosting, Changelog, Status, search), the page tree on the left (248px, from lg)
 * and the page. Each page draws its own text column and "On this page" rail.
 * On docs.<apex> links to the main site are absolute (the middleware rewrites "/" to the docs).
 */
export default async function DocsLayout({ children }: { children: React.ReactNode }) {
  const [t, pages, navTree] = await Promise.all([getTranslations("docs"), getTranslations("shell.nav.items"), docsNavTree()]);
  // The bar, the tree and the search run in the browser, so they get their words from here. A message
  // with a value known only there is handed over with the {place} still in it (lib/fill-text.ts).
  const tree = { tabPages: t("tree.tabPages", { tab: "{tab}" }), allPages: t("tree.allPages") };
  const barText = {
    sections: t("bar.sections"),
    changelog: pages("changelog.label"),
    status: pages("status.label"),
    drawer: {
      open: t("drawer.open"),
      label: t("drawer.label"),
      closeMenu: t("drawer.closeMenu"),
      title: t("drawer.title"),
      close: t("drawer.close"),
      tree,
    },
    search: {
      open: t("search.open"),
      closeSearch: t("search.closeSearch"),
      title: t("search.title"),
      placeholder: t("search.placeholder"),
      close: t("search.close"),
      failed: t("search.failed"),
      loading: t("search.loading"),
      hint: t("search.hint"),
      noMatch: t("search.noMatch", { query: "{query}" }),
      corrected: t("search.corrected", { query: "{query}", corrected: "{corrected}" }),
      results: t("search.results"),
      toMove: t("search.toMove", { keys: "{keys}" }),
      toOpen: t("search.toOpen", { keys: "{keys}" }),
      toClose: t("search.toClose", { keys: "{keys}" }),
    },
  };
  const onApex = getDocsOrigin() === null;
  const nav = siteNav(onApex);

  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <SiteHeader onApex={onApex} wide />
      <DocsTreeProvider tree={navTree}>
        <DocsBar changelogUrl={nav.changelog} statusUrl={statusUrl()} text={barText} />

        <div className="mx-auto flex w-full max-w-[88rem] flex-1 px-6">
          <aside data-docs-scroll className="sticky top-[6.5rem] hidden h-[calc(100vh-6.5rem)] w-[248px] shrink-0 overflow-y-auto border-r border-border py-6 pr-4 lg:block print:hidden">
            <DocsSidebar text={tree} />
          </aside>
          <main id="main" className="min-w-0 flex-1 lg:pl-10">
            {children}
          </main>
        </div>
      </DocsTreeProvider>

      <div className="print:hidden">
        <SiteFooter onApex={onApex} />
      </div>
    </div>
  );
}
