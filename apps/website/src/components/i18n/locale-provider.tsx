"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { splitLocalePrefix } from "@/lib/i18n/href";
import { englishText, type EnglishText } from "@/lib/i18n/text-language";
import { isTranslatedPath } from "@/lib/i18n/translations";

export interface SiteLocaleValue {
  locale: string;
  /**
   * True while links must load a new document instead of navigating in place: this page has no
   * language of its own (an excluded page), more than one language is on, and the root layout with
   * its <html lang> has to be rendered again for the next page.
   */
  reload: boolean;
  /** More than one language is switched on. */
  multilingual: boolean;
}

/** The default serves everything outside the provider, such as the global error page. */
const SiteLocaleContext = createContext<SiteLocaleValue>({ locale: "en", reload: false, multilingual: false });

export function SiteLocaleProvider({ locale, reload, multilingual, children }: SiteLocaleValue & { children: ReactNode }) {
  return <SiteLocaleContext.Provider value={{ locale, reload, multilingual }}>{children}</SiteLocaleContext.Provider>;
}

export function useSiteLocale(): SiteLocaleValue {
  return useContext(SiteLocaleContext);
}

/** usePathname() without a language prefix, if it has one: compare it with the English paths of the navigation. */
export function useSitePathname(): string {
  return splitLocalePrefix(usePathname() ?? "/").path;
}

/** recordLanguage() of lib/i18n/server.ts for the browser: attributes for another page's title, by its app path. */
export function useRecordLanguage(): (path: string) => EnglishText {
  const { locale } = useSiteLocale();
  return (path) => (isTranslatedPath(path, locale) ? {} : englishText(locale));
}
