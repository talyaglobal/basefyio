/**
 * The English source, one file per namespace: messages/en/<namespace>.json. A new namespace is one
 * import and one entry here; its keys are typed from then on (types.d.ts). Server only: importing
 * this file from a client component would ship every catalog to the browser.
 */
import errors from "../../messages/en/errors.json";
import home from "../../messages/en/home.json";
import language from "../../messages/en/language.json";
import meta from "../../messages/en/meta.json";
import shell from "../../messages/en/shell.json";
import ui from "../../messages/en/ui.json";

export const ENGLISH = { errors, home, language, meta, shell, ui };
