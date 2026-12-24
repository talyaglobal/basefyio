/**
 * The languages switched on, read from the server's environment on every call (never baked into the
 * build): I18N_SITE_LOCALES=en,tr,de. Server and middleware only.
 */
import { enabledLocales } from "@basefyio/i18n";

const options = { allowPseudo: process.env.NODE_ENV !== "production" };

export function siteLocales(): string[] {
  return enabledLocales("site", process.env, options);
}
