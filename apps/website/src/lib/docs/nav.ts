import "server-only";
import { getTranslations } from "next-intl/server";
import { getSiteLocale } from "@/lib/i18n/server";
import { englishText } from "@/lib/i18n/text-language";
import { hasTranslation } from "@/lib/i18n/translations";
import type { DocsNavTree } from "./nav-tree";
import { docsPageIn } from "./source";
import { DOCS_TABS, treeKey } from "./tree";

/** The page tree in the reader's language. A page without a translation keeps its English name, marked as English. */
export async function docsNavTree(): Promise<DocsNavTree> {
  const [{ locale }, t] = await Promise.all([getSiteLocale(), getTranslations("docs.tree")]);
  const word = (kind: "tabs" | "groups", title: string) => t(`${kind}.${treeKey(title)}` as Parameters<typeof t>[0]);
  return DOCS_TABS.map((tab) => ({
    id: tab.id,
    label: word("tabs", tab.id),
    href: tab.href,
    groups: tab.groups.map((group) => ({
      title: word("groups", group.title),
      pages: group.pages.map((page) => ({
        href: page.href,
        nav: docsPageIn(page, locale).nav,
        ...(hasTranslation("docs", page.slug, locale) ? {} : { language: englishText(locale) }),
      })),
    })),
  }));
}
