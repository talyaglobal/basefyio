import { createTranslator } from "next-intl";
import type { Messages, NamespaceKeys, NestedKeyOf } from "next-intl";
import type { Translator } from "./translator";
import { ENGLISH } from "./english";

/**
 * A translator of the English catalog whatever the request's language: for what is published in
 * English only (llms.txt, llms-full.txt, the head of a page whose body has no translation). Server
 * only, like english.ts.
 */
export function englishTranslator<Path extends NamespaceKeys<Messages, NestedKeyOf<Messages>>>(namespace: Path): Translator<Path> {
  return createTranslator({ locale: "en", messages: ENGLISH, namespace: namespace as never }) as unknown as Translator<Path>;
}
