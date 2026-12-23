import { createTranslator } from "next-intl";
import type { Translator } from "./translator";
import { ENGLISH } from "./english";

/**
 * A translator of the English catalog whatever the request's language: for what is published in
 * English only (llms.txt, llms-full.txt). Server only, like english.ts.
 */
export function englishTranslator<Namespace extends keyof typeof ENGLISH>(namespace: Namespace): Translator<Namespace> {
  return createTranslator({ locale: "en", messages: ENGLISH, namespace }) as unknown as Translator<Namespace>;
}
