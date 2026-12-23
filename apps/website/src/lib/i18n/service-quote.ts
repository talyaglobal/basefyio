import type { Translator } from "../../i18n/translator";
import { formatFigure } from "./numbers.ts";

/**
 * The message the service refuses a project over the Free limit with, as a page quotes it: English
 * whatever the page's language, with English plural rules and figures. Pass the English translator.
 */
export function projectLimitQuote(service: Translator<"service">, count: number): string {
  return service("projectLimit", { count, projects: formatFigure(count, "en") });
}
