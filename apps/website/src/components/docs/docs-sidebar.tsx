"use client";

import { useEffect, useRef } from "react";
import { LocaleLink } from "@/ui/locale-link";
import { useRecordLanguage, useSitePathname } from "@/components/i18n/locale-provider";
import { cx } from "@/ui/cx";
import { docsPath, normalizeDocsPathname } from "@/lib/public-hosts";
import { DOCS_PAGES, DOCS_TABS, type DocsTab } from "@/lib/docs/tree";
import { fillText } from "@/lib/fill-text";

/** `tabPages` keeps its {tab} place: the tab the reader is in is known only here. */
export type DocsTreeText = Record<"tabPages" | "allPages", string>;

/** The tab the current page belongs to (Guides for anything unknown). */
export function useDocsLocation(): { href: string; tab: DocsTab } {
  const href = normalizeDocsPathname(useSitePathname());
  const page = DOCS_PAGES.find((p) => p.href === href);
  const tab = DOCS_TABS.find((t) => t.id === page?.tab) ?? DOCS_TABS[0];
  return { href, tab };
}

/**
 * Scrolls the scroller that holds the tree so the current page's link is inside it. Only the
 * scroller moves (never the page itself), and nothing moves when the link is already visible.
 */
export function revealCurrent(root: HTMLElement | null): void {
  const link = root?.querySelector<HTMLElement>('[aria-current="page"], [aria-current="location"]');
  const scroller = link?.closest<HTMLElement>("[data-docs-scroll]");
  if (!link || !scroller) return;
  const box = scroller.getBoundingClientRect();
  const row = link.getBoundingClientRect();
  if (row.top >= box.top && row.bottom <= box.bottom) return;
  scroller.scrollTop += row.top - box.top - (box.height - row.height) / 2;
}

function TabTree({ tab, current }: { tab: DocsTab; current: string }) {
  const language = useRecordLanguage();
  return (
    <>
      {tab.groups.map((group) => (
        <div key={group.title} className="pb-4">
          {/* A group of one page with the group's own name ("Storage") shows the link alone, not the name twice. */}
          {group.pages.length === 1 && group.pages[0].nav === group.title ? null : (
            <p className="px-2 pb-1 text-body-sm font-medium text-muted-foreground" {...language("/docs")}>{group.title}</p>
          )}
          <ul className="flex flex-col">
            {group.pages.map((page) => {
              const active = page.href === current;
              return (
                <li key={page.href} {...language(page.href)}>
                  <LocaleLink
                    href={docsPath(page.href)}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex min-h-control items-center rounded-[6px] px-2 py-1 text-body transition-colors duration-fast",
                      // Hover changes the text colour only: a filled row always means "you are here".
                      active ? "bg-selected font-medium text-brand-text" : "text-muted-foreground hover:text-foreground",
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
export function DocsSidebar({ mode = "tab", text }: { mode?: "tab" | "all"; text: DocsTreeText }) {
  const { href, tab } = useDocsLocation();
  const language = useRecordLanguage();
  const ref = useRef<HTMLElement>(null);
  // On mount (the drawer mounts when it opens) and whenever the page changes.
  useEffect(() => revealCurrent(ref.current), [href]);
  if (mode === "tab") {
    return (
      <nav ref={ref} aria-label={fillText(text.tabPages, { tab: tab.label })}>
        <TabTree tab={tab} current={href} />
      </nav>
    );
  }
  return (
    <nav ref={ref} aria-label={text.allPages}>
      {DOCS_TABS.map((t) => (
        <div key={t.id} className="border-b border-border pb-2 pt-4 first:pt-0 last:border-b-0">
          <p className="px-2 pb-2 text-title-sm text-foreground" {...language("/docs")}>{t.label}</p>
          <TabTree tab={t} current={href} />
        </div>
      ))}
    </nav>
  );
}
