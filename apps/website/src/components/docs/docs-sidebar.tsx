"use client";

import { LocaleLink } from "@/ui/locale-link";
import { useSitePathname } from "@/components/i18n/locale-provider";
import { cx } from "@/ui/cx";
import { docsPath, normalizeDocsPathname } from "@/lib/public-hosts";
import { DOCS_PAGES, DOCS_TABS, type DocsTab } from "@/lib/docs/tree";

/** The tab the current page belongs to (Guides for anything unknown). */
export function useDocsLocation(): { href: string; tab: DocsTab } {
  const href = normalizeDocsPathname(useSitePathname());
  const page = DOCS_PAGES.find((p) => p.href === href);
  const tab = DOCS_TABS.find((t) => t.id === page?.tab) ?? DOCS_TABS[0];
  return { href, tab };
}

function TabTree({ tab, current }: { tab: DocsTab; current: string }) {
  return (
    <>
      {tab.groups.map((group) => (
        <div key={group.title} className="pb-4">
          {/* A group of one page with the group's own name ("Storage") shows the link alone, not the name twice. */}
          {group.pages.length === 1 && group.pages[0].nav === group.title ? null : (
            <p className="px-2 pb-1 text-body-sm font-medium text-muted-foreground">{group.title}</p>
          )}
          <ul className="flex flex-col">
            {group.pages.map((page) => {
              const active = page.href === current;
              return (
                <li key={page.href}>
                  <LocaleLink
                    href={docsPath(page.href)}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex min-h-control items-center rounded-[6px] px-2 py-1 text-body transition-colors duration-fast",
                      active ? "bg-selected font-medium text-foreground" : "text-muted-foreground hover:bg-hover hover:text-foreground",
                    )}
                  >
                    {page.nav}
                  </LocaleLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );
}

/**
 * The page tree. "tab" (the desktop sidebar) lists the groups of the tab the reader is in;
 * "all" (the mobile drawer) lists every tab, each under its own name.
 */
export function DocsSidebar({ mode = "tab" }: { mode?: "tab" | "all" }) {
  const { href, tab } = useDocsLocation();
  if (mode === "tab") {
    return (
      <nav aria-label={`${tab.label} pages`}>
        <TabTree tab={tab} current={href} />
      </nav>
    );
  }
  return (
    <nav aria-label="Documentation pages">
      {DOCS_TABS.map((t) => (
        <div key={t.id} className="border-b border-border pb-2 pt-4 first:pt-0 last:border-b-0">
          <p className="px-2 pb-2 text-title-sm text-foreground">{t.label}</p>
          <TabTree tab={t} current={href} />
        </div>
      ))}
    </nav>
  );
}
