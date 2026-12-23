import type { ReactNode } from "react";
import type { TextLanguage } from "@/lib/i18n/text-language";

/**
 * Record text beside the site's own words in one element: "Docs, status" after a translated label.
 * With a language of its own it gets a <span> that says so; otherwise nothing is added.
 */
export function RecordText({ language, children }: { language: TextLanguage; children: ReactNode }) {
  return language.lang ? <span {...language}>{children}</span> : <>{children}</>;
}
