"use client";

import { LocaleAnchor, LocaleLink } from "@/ui/locale-link";
import { useRecordLanguage } from "@/components/i18n/locale-provider";
import { cx } from "@/ui/cx";
import { docsPath } from "@/lib/public-hosts";
import { DOCS_TABS } from "@/lib/docs/tree";
import { DocsMobileNav, type DocsDrawerText } from "./docs-mobile-nav";
import { DocsSearch, type DocsSearchText } from "./docs-search";
import { useDocsLocation } from "./docs-sidebar";

export interface DocsBarText {
  sections: string;
  changelog: string;
  status: string;
  search: DocsSearchText;
  drawer: DocsDrawerText;
}

/**
 * The docs bar under the site header: Guides · Reference · Self-hosting (the selected one has the
 * 2px cobalt rule), Changelog and Status, and search. Below lg the page tree opens from "Pages";
 * below sm the tabs move into that drawer and search takes the rest of the bar.
 */
export function DocsBar({ changelogUrl, statusUrl, text }: { changelogUrl: string; statusUrl: string; text: DocsBarText }) {
  const { tab } = useDocsLocation();
  const language = useRecordLanguage();
  const linkClass = "inline-flex h-12 items-center whitespace-nowrap border-b-2 px-1 text-body font-medium transition-colors duration-fast";

  return (
    <div className="sticky top-14 z-30 border-b border-border bg-background print:hidden">
      <div className="mx-auto flex h-12 w-full max-w-[88rem] items-center gap-4 px-6">
        <DocsMobileNav text={text.drawer} />
        <nav aria-label={text.sections} className="hidden min-w-0 flex-1 items-center gap-5 overflow-x-auto sm:flex">
          {DOCS_TABS.map((t) => {
            const selected = t.id === tab.id;
            return (
              <LocaleLink
                key={t.id}
                href={docsPath(t.href)}
                aria-current={selected ? "true" : undefined}
                {...language("/docs")}
                className={cx(
                  linkClass,
                  "focus-visible:outline-offset-[-2px]",
                  selected ? "border-link text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {t.label}
              </LocaleLink>
            );
          })}
          <span aria-hidden="true" className="h-5 border-l border-border" />
          <LocaleAnchor href={changelogUrl} className={cx(linkClass, "border-transparent text-muted-foreground hover:text-foreground")}>
            {text.changelog}
          </LocaleAnchor>
          <LocaleAnchor href={statusUrl} className={cx(linkClass, "border-transparent text-muted-foreground hover:text-foreground")}>
            {text.status}
          </LocaleAnchor>
        </nav>
        <DocsSearch className="min-w-0 flex-1 sm:w-56 sm:flex-none" text={text.search} />
      </div>
    </div>
  );
}
