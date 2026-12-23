import { getLocale } from "@basefyio/i18n";
import type { LanguageOption } from "./language-switcher";

/** A language as the menus list it: its code and its own name, from the registry. */
export function languageOption(code: string): LanguageOption {
  return { code, nativeName: getLocale(code)?.nativeName ?? code };
}
