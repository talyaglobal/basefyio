import type { EnglishText } from "@/lib/i18n/text-language";

/** The page tree as the browser gets it (nav.ts makes it): names in the reader's language, addresses as app paths. */
export interface DocsNavPage {
  href: string;
  nav: string;
  /** Set when the name is English in another language's tree. */
  language?: EnglishText;
}
export interface DocsNavTab {
  id: string;
  label: string;
  /** Where the tab link goes: its first page. */
  href: string;
  groups: Array<{ title: string; pages: DocsNavPage[] }>;
}
export type DocsNavTree = DocsNavTab[];
