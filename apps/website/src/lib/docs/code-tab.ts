import type { CodeLanguage } from "@/ui/highlight";

/** Names, the same in every language. */
export const LANGUAGE_LABEL: Partial<Record<CodeLanguage, string>> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
  go: "Go",
  dart: "Dart",
  swift: "Swift",
  kotlin: "Kotlin",
  http: "HTTP",
  sql: "SQL",
  json: "JSON",
};

/**
 * What the choice of a code tab is remembered by. A shell tab is labelled with a word that is
 * translated ("Terminal"), so its id is fixed here; the other ids are the names the tabs show. They
 * are also the values already in readers' browsers from when the label itself was stored.
 */
export function codeTabId(tab: { title?: string; lang: CodeLanguage }): string {
  return tab.title ?? (tab.lang === "bash" ? "Terminal" : (LANGUAGE_LABEL[tab.lang] ?? tab.lang));
}
