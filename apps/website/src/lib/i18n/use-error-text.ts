import { useEffect, useState } from "react";
import errors from "../../../messages/en/errors.json";
import { documentLocale } from "./document-locale";
import { mergeMessages } from "./messages";

const ENGLISH = errors.screen;

/**
 * The text of the error screens (app/error.tsx, app/global-error.tsx) and the language it is in.
 * They have no server parent and may render outside every provider, so they start in English and
 * fetch their one small catalog only when they are on screen; when that fails too, English stays.
 * The messages of errors.screen are therefore plain text: no arguments, no tags (messages.test.ts).
 */
export function useErrorText() {
  // Read once, before the <html> of global-error.tsx replaces the one the server wrote.
  const [page] = useState(documentLocale);
  const [translated, setTranslated] = useState<typeof ENGLISH | null>(null);

  useEffect(() => {
    if (page.lang === "en") return;
    let shown = true;
    import(`../../../messages/${page.lang}/errors.json`)
      .then((catalog) => {
        if (shown) setTranslated(mergeMessages(ENGLISH, catalog.default.screen) as typeof ENGLISH);
      })
      .catch(() => {
        /* Not translated yet, or the network is the reason for the error. */
      });
    return () => {
      shown = false;
    };
  }, [page]);

  return translated ? { text: translated, ...page } : { text: ENGLISH, lang: "en", dir: "ltr" as const };
}
