'use strict';
// Registry, enabled lists, negotiation and the locale cookie. Dependency-free CommonJS (like
// packages/ui), so Next.js, vitest, jest and the NestJS build all load it without a build step.
// The country and time zone tables live in ./countries, ./zones and ./zone-locales, so this entry stays small.

const data = require('./data/locales.json');

const LOCALES = data.locales;
const PSEUDO_LOCALE = data.pseudo;
const DEFAULT_LOCALE = 'en';
const LOCALE_CODES = LOCALES.map((l) => l.code);

const byLowerCode = new Map(LOCALES.map((l) => [l.code.toLowerCase(), l]));
const byPrefix = new Map(LOCALES.filter((l) => l.prefix).map((l) => [l.prefix, l]));

/** True for a code a user may choose, in its exact spelling. The pseudo-locale is not one. */
function isLocale(value) {
  return typeof value === 'string' && LOCALE_CODES.includes(value);
}

/** The registry entry of a code (any case), the pseudo-locale included. */
function getLocale(code) {
  if (typeof code !== 'string') return undefined;
  const key = code.trim().toLowerCase();
  return key === PSEUDO_LOCALE.code.toLowerCase() ? PSEUDO_LOCALE : byLowerCode.get(key);
}

/** The locale of a URL prefix ("pt" gives pt-BR). English has no prefix. */
function localeForPrefix(prefix) {
  return typeof prefix === 'string' ? byPrefix.get(prefix)?.code : undefined;
}

// ---------- enabled lists ----------

const ENABLED_ENV = {
  site: 'I18N_SITE_LOCALES',
  auth: 'I18N_AUTH_LOCALES',
  app: 'I18N_APP_LOCALES',
  console: 'I18N_CONSOLE_LOCALES',
  email: 'I18N_EMAIL_LOCALES',
};

/**
 * Parses one comma-separated list. Unknown codes are ignored, `en` is always first, the rest keeps
 * registry order. The pseudo-locale is dropped unless `allowPseudo` is set (development and CI).
 */
function parseLocaleList(value, options) {
  const wanted = new Set(
    String(value ?? '')
      .split(',')
      .map((s) => getLocale(s)?.code)
      .filter(Boolean),
  );
  const out = LOCALE_CODES.filter((c) => c === DEFAULT_LOCALE || wanted.has(c));
  if (options?.allowPseudo && wanted.has(PSEUDO_LOCALE.code)) out.push(PSEUDO_LOCALE.code);
  return out;
}

/** The languages switched on for one surface: site, auth (the dashboard's sign-in pages), app, console or email. */
function enabledLocales(surface, env, options) {
  const name = Object.prototype.hasOwnProperty.call(ENABLED_ENV, surface) ? ENABLED_ENV[surface] : undefined;
  if (!name) throw new Error(`unknown i18n surface: ${surface}`);
  return parseLocaleList(env[name], options);
}

// ---------- negotiation ----------

/** A tag as its language and the subtags that describe it, lower-cased. */
function splitTag(tag) {
  const parts = tag.trim().toLowerCase().replace(/_/g, '-').split('-');
  // Only the subtags before an extension or private-use singleton (-u-, -x-) describe the language.
  const end = parts.findIndex((p, i) => i > 0 && p.length === 1);
  return { parts, language: parts[0], subtags: parts.slice(1, end === -1 ? undefined : end) };
}

/** zh-Hant in any form, and zh-TW, zh-HK, zh-MO unless they name the Simplified script. */
function isTraditionalChinese(tag) {
  const { language, subtags } = splitTag(tag);
  if (subtags.includes('hant')) return true;
  return language === 'zh' && !subtags.includes('hans') && subtags.some((s) => ['tw', 'hk', 'mo'].includes(s));
}

/**
 * The registry code a BCP-47 tag stands for, or undefined. Traditional Chinese (zh-TW, zh-HK,
 * zh-MO, zh-Hant) is a different written language and never becomes zh-Hans.
 */
function matchLocale(tag) {
  if (typeof tag !== 'string') return undefined;
  const { parts, language, subtags } = splitTag(tag);
  const exact = getLocale(parts.join('-'));
  if (exact) return exact.code;
  if (language === 'zh' || language === 'cmn') {
    if (subtags.includes('hans')) return 'zh-Hans';
    if (subtags.some((s) => ['hant', 'tw', 'hk', 'mo', 'yue'].includes(s))) return undefined;
    return 'zh-Hans';
  }
  if (language === 'pt') return 'pt-BR';
  if (language === 'in') return 'id'; // the pre-1989 code some Android versions still send
  return byLowerCode.get(language)?.code;
}

/** Accept-Language as [{ tag, q }], best first, header order kept between equals. q=0 is dropped. */
function parseAcceptLanguage(header) {
  return String(header ?? '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.split(';').map((s) => s.trim());
      const weight = params.find((p) => /^q\s*=/i.test(p));
      const raw = weight === undefined ? '1' : weight.replace(/^q\s*=\s*/i, '');
      const q = /^(?:0(?:\.\d*)?|1(?:\.0*)?|\.\d+)$/.test(raw) ? Number(raw) : 0;
      return { tag, q };
    })
    .filter((e) => /^[A-Za-z]{1,8}(?:[-_][A-Za-z0-9]{1,8})*$/.test(e.tag) && e.q > 0)
    .sort((a, b) => b.q - a.q);
}

/**
 * The language of one request, in the fixed order: URL prefix, cookie, signed-in user, the site's
 * language, country, Accept-Language, time zone hint, English. Only an enabled language can win;
 * anything else falls through.
 * In Accept-Language, a bare "zh" after a Traditional Chinese tag is skipped: it is that browser's
 * generic fallback, not a request for Simplified Chinese.
 * `siteLocale` is what parseSiteLocaleCookie() read: the language the website showed when the reader followed a
 * link to the dashboard. Only a click writes it, so unlike a country it needs no browser language beside it.
 * `countryLocale` is what localeForCountry() of ./countries found; a caller that passes none skips the
 * step. It counts only when Accept-Language names a language, whichever: every browser names one, while a
 * crawler or a monitor does not and must get English wherever its address is, because an indexed page has
 * to be the English one. A Traditional Chinese reader is not given Simplified Chinese for being in China.
 * `zoneLocale` is what parseZoneHint() read. `source: 'default'` is the only result the <head> script
 * of ./zone-hint acts on.
 */
function negotiate(input) {
  const { prefix, cookie, userLocale, siteLocale, acceptLanguage, countryLocale, zoneLocale, enabled } = input;
  const on = (code) => code !== undefined && (code === DEFAULT_LOCALE || enabled.includes(code));

  const fromPrefix = localeForPrefix(prefix);
  if (on(fromPrefix)) return { locale: fromPrefix, source: 'prefix' };

  const fromCookie = getLocale(cookie)?.code;
  if (on(fromCookie)) return { locale: fromCookie, source: 'cookie' };

  const fromUser = getLocale(userLocale)?.code;
  if (on(fromUser)) return { locale: fromUser, source: 'user' };

  const fromSite = getLocale(siteLocale)?.code;
  if (on(fromSite)) return { locale: fromSite, source: 'site' };

  const languages = parseAcceptLanguage(acceptLanguage);
  const fromCountry = getLocale(countryLocale)?.code;
  if (languages.length > 0 && on(fromCountry) && !(fromCountry === 'zh-Hans' && languages.some((l) => isTraditionalChinese(l.tag)))) {
    return { locale: fromCountry, source: 'country' };
  }

  let traditionalSeen = false;
  for (const { tag } of languages) {
    if (isTraditionalChinese(tag)) traditionalSeen = true;
    else if (traditionalSeen && tag.toLowerCase() === 'zh') continue;
    const code = matchLocale(tag);
    if (on(code)) return { locale: code, source: 'accept-language' };
  }

  const fromZone = getLocale(zoneLocale)?.code;
  if (on(fromZone)) return { locale: fromZone, source: 'time-zone' };

  return { locale: DEFAULT_LOCALE, source: 'default' };
}

// ---------- cookie ----------

const LOCALE_COOKIE = 'bf_locale';
const LOCALE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/**
 * The cookie domain shared by the site, docs, status, app and admin hosts (".basefyio.com").
 * Same derivation as getRootDomain() in apps/admin-ui/lib/auth.ts (the basefyio_logged_in marker);
 * additionally a bare IP address gets a host-only cookie, because browsers refuse a domain there.
 */
function cookieDomain(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase();
  if (!host || host === 'localhost' || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host)) return undefined;
  const parts = host.split('.');
  if (parts.length < 2) return undefined;
  return `.${parts.slice(-2).join('.')}`;
}

/** Attributes for a cookie library; `maxAge` is in seconds. */
function localeCookieOptions({ hostname, secure }) {
  const domain = cookieDomain(hostname);
  return {
    path: '/',
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: 'lax',
    ...(domain ? { domain } : {}),
    ...(secure ? { secure: true } : {}),
  };
}

/** A Set-Cookie value, also valid for document.cookie. Throws on a code outside the registry. */
function serializeLocaleCookie(code, target) {
  const locale = getLocale(code);
  if (!locale) throw new Error(`unknown locale: ${code}`);
  const o = localeCookieOptions(target);
  return [
    `${LOCALE_COOKIE}=${locale.code}`,
    `Path=${o.path}`,
    `Max-Age=${o.maxAge}`,
    'SameSite=Lax',
    ...(o.domain ? [`Domain=${o.domain}`] : []),
    ...(o.secure ? ['Secure'] : []),
  ].join('; ');
}

function localeInCookie(header, name) {
  for (const pair of String(header ?? '').split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1 || pair.slice(0, eq).trim() !== name) continue;
    const locale = getLocale(pair.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1'));
    if (locale) return locale.code;
  }
  return undefined;
}

/** The first valid bf_locale in a Cookie header (or document.cookie), as a registry code. */
function parseLocaleCookie(header) {
  return localeInCookie(header, LOCALE_COOKIE);
}

// ---------- hand-over from the website to the dashboard ----------

/**
 * Session cookie the website writes when the reader follows a link to the dashboard: the language the
 * site was showing. The dashboard's hosts do not know the visitor's country, so without it a page that was
 * Turkish because of the country would lead to an English sign-in page. A guess, not a choice: it stays
 * apart from bf_locale, which beats it, and is never copied into bf_locale or the account.
 */
const SITE_LOCALE_COOKIE = 'bf_site_locale';

/** A document.cookie value for it: no lifetime, so it ends with the browser session. Throws on an unknown code. */
function serializeSiteLocaleCookie(code, target) {
  const locale = getLocale(code);
  if (!locale) throw new Error(`unknown locale: ${code}`);
  const o = localeCookieOptions(target);
  return [
    `${SITE_LOCALE_COOKIE}=${locale.code}`,
    `Path=${o.path}`,
    'SameSite=Lax',
    ...(o.domain ? [`Domain=${o.domain}`] : []),
    ...(o.secure ? ['Secure'] : []),
  ].join('; ');
}

/** The first valid bf_site_locale in a Cookie header, as a registry code. */
function parseSiteLocaleCookie(header) {
  return localeInCookie(header, SITE_LOCALE_COOKIE);
}

// ---------- time zone hint ----------

/**
 * Session cookie written only by the script of ./zone-hint: a locale code, or "-" for "looked,
 * nothing found". It is that script's loop guard, so a server reads it and never deletes it.
 */
const ZONE_HINT_COOKIE = 'bf_tz_locale';

/**
 * The enabled locale in a Cookie header (or document.cookie), or in the bare cookie value.
 * "-", unknown or disabled codes and garbage give undefined; it never throws.
 */
function parseZoneHint(cookieHeaderOrValue, enabled) {
  if (typeof cookieHeaderOrValue !== 'string' || !Array.isArray(enabled)) return undefined;
  const bare = !/[=;]/.test(cookieHeaderOrValue);
  for (const pair of cookieHeaderOrValue.split(';')) {
    const eq = pair.indexOf('=');
    if (!bare && (eq === -1 || pair.slice(0, eq).trim() !== ZONE_HINT_COOKIE)) continue;
    const code = getLocale(pair.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1'))?.code;
    if (code && enabled.includes(code)) return code;
  }
  return undefined;
}

module.exports = {
  LOCALES,
  PSEUDO_LOCALE,
  DEFAULT_LOCALE,
  LOCALE_CODES,
  ENABLED_ENV,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
  SITE_LOCALE_COOKIE,
  ZONE_HINT_COOKIE,
  isLocale,
  getLocale,
  localeForPrefix,
  parseLocaleList,
  enabledLocales,
  matchLocale,
  parseAcceptLanguage,
  negotiate,
  cookieDomain,
  localeCookieOptions,
  serializeLocaleCookie,
  parseLocaleCookie,
  serializeSiteLocaleCookie,
  parseSiteLocaleCookie,
  parseZoneHint,
};
