/**
 * The languages switched on, read from the server's environment on every call (never baked into the
 * build): I18N_SITE_LOCALES=en,tr,de. Server and middleware only.
 */
import { ENABLED_ENV, enabledLocales, type I18nSurface } from "@basefyio/i18n";

const options = { allowPseudo: process.env.NODE_ENV !== "production" };

export function siteLocales(): string[] {
  return enabledLocales("site", process.env, options);
}

/**
 * Every language any surface has on. The time zone hint cookie is shared by the site, the dashboard
 * and the console, so the lookup covers all of them; each server decides what it does with the answer.
 */
export function allSurfaceLocales(): string[] {
  const surfaces = Object.keys(ENABLED_ENV) as I18nSurface[];
  return [...new Set(surfaces.flatMap((s) => enabledLocales(s, process.env)))];
}
