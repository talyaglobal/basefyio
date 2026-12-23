import { cache } from 'react';
import { headers } from 'next/headers';
import {
  ENABLED_ENV,
  enabledLocales,
  negotiate,
  parseLocaleCookie,
  parseZoneHint,
  type AnyLocaleCode,
  type I18nSurface,
  type LocaleSource,
} from '@basefyio/i18n';
import { SURFACE_HEADER, type UiSurface } from '@/lib/i18n/surface';

export interface RequestLocale {
  locale: AnyLocaleCode;
  source: LocaleSource;
  surface: UiSurface;
  /** The languages switched on for this surface; English is always first. */
  enabled: AnyLocaleCode[];
}

type Env = Record<string, string | undefined>;

/** The pseudo-locale en-XA works under `next dev` only, never in a production server. */
const listOptions = (env: Env) => ({ allowPseudo: env.NODE_ENV !== 'production' });

/**
 * The language of one request. The signed-in user's saved language is not an input: the session lives
 * in localStorage, so the server never knows the user. The dashboard copies the saved language into
 * the cookie instead (lib/i18n/profile-sync.ts).
 */
export function resolveLocale(header: (name: string) => string | null, env: Env): RequestLocale {
  const surface: UiSurface = header(SURFACE_HEADER) === 'console' ? 'console' : 'app';
  const enabled = enabledLocales(surface, env, listOptions(env));
  const cookies = header('cookie');
  const { locale, source } = negotiate({
    cookie: parseLocaleCookie(cookies),
    acceptLanguage: header('accept-language'),
    zoneLocale: parseZoneHint(cookies, enabled),
    enabled,
  });
  return { locale, source, surface, enabled };
}

/** Every language enabled anywhere: the time zone cookie is shared by all hosts, so one lookup serves them all. */
export function zoneHintLocales(env: Env): AnyLocaleCode[] {
  const surfaces = Object.keys(ENABLED_ENV) as I18nSurface[];
  return [...new Set(surfaces.flatMap((s) => enabledLocales(s, env)))];
}

/** Resolved once per request; the I18N_* lists are read at run time, so a change needs no rebuild. */
export const getRequestLocale = cache(async (): Promise<RequestLocale> => {
  const h = await headers();
  return resolveLocale((name) => h.get(name), process.env);
});
