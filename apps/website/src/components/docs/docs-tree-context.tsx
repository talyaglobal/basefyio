"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useSitePathname } from "@/components/i18n/locale-provider";
import type { DocsNavTab, DocsNavTree } from "@/lib/docs/nav-tree";
import { normalizeDocsPathname } from "@/lib/public-hosts";

const DocsTreeContext = createContext<DocsNavTree>([]);

/** Hands the page tree of the docs layout to the bar, the sidebar and the drawer. */
export function DocsTreeProvider({ tree, children }: { tree: DocsNavTree; children: ReactNode }) {
  return <DocsTreeContext.Provider value={tree}>{children}</DocsTreeContext.Provider>;
}

/** The tree, the page the reader is on and the tab it belongs to (the first one for anything unknown). */
export function useDocsTree(): { tree: DocsNavTree; href: string; tab: DocsNavTab } {
  const tree = useContext(DocsTreeContext);
  const href = normalizeDocsPathname(useSitePathname());
  const tab = tree.find((t) => t.groups.some((g) => g.pages.some((p) => p.href === href))) ?? tree[0];
  return { tree, href, tab };
}
