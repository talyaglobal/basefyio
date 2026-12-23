export type LocaleCode =
  | 'en' | 'tr' | 'es' | 'pt-BR' | 'fr' | 'de' | 'ru' | 'zh-Hans' | 'ja' | 'ko' | 'hi' | 'id' | 'ar';
/** Development and CI only; never offered to users. */
export type PseudoLocaleCode = 'en-XA';
export type AnyLocaleCode = LocaleCode | PseudoLocaleCode;
export type FontKey = 'latin' | 'cyrillic' | 'devanagari' | 'arabic' | 'cjk-sc' | 'cjk-jp' | 'cjk-kr';

export interface LocaleInfo<C extends string = LocaleCode> {
  /** BCP-47 tag; also the hreflang value. */
  code: C;
  /** URL prefix on the marketing site; null for English and the pseudo-locale. */
  prefix: string | null;
  nativeName: string;
  englishName: string;
  dir: 'ltr' | 'rtl';
  /** Locale for the Intl constructors. */
  intl: string;
  /** og:locale value. */
  og: string;
  /** Stripe Elements locale ("en" where Stripe has none: Hindi). */
  stripe: string;
  /** Stripe Checkout and Billing Portal locale ("en" where Stripe has none: Hindi and Arabic). */
  stripeCheckout: string;
  font: FontKey;
}

export declare const LOCALES: ReadonlyArray<LocaleInfo>;
export declare const PSEUDO_LOCALE: LocaleInfo<PseudoLocaleCode>;
export declare const DEFAULT_LOCALE: 'en';
export declare const LOCALE_CODES: ReadonlyArray<LocaleCode>;

export declare function isLocale(value: unknown): value is LocaleCode;
export declare function getLocale(code: string | null | undefined): LocaleInfo<AnyLocaleCode> | undefined;
export declare function localeForPrefix(prefix: string | null | undefined): LocaleCode | undefined;

export type I18nSurface = 'site' | 'auth' | 'app' | 'console' | 'email';
export declare const ENABLED_ENV: Readonly<Record<I18nSurface, string>>;
export interface LocaleListOptions {
  /** Keep en-XA when the list names it. Development and CI only. */
  allowPseudo?: boolean;
}
export declare function parseLocaleList(value: string | null | undefined, options?: LocaleListOptions): AnyLocaleCode[];
export declare function enabledLocales(
  surface: I18nSurface,
  env: Record<string, string | undefined>,
  options?: LocaleListOptions,
): AnyLocaleCode[];

export type LocaleSource = 'prefix' | 'cookie' | 'user' | 'site' | 'country' | 'accept-language' | 'time-zone' | 'default';
export interface NegotiateInput {
  /** First path segment of the URL, without slashes. */
  prefix?: string | null;
  /** Value of the bf_locale cookie. */
  cookie?: string | null;
  /** User.locale of the signed-in user. */
  userLocale?: string | null;
  /** What parseSiteLocaleCookie() returned: the language the website showed when the reader left it for the dashboard. */
  siteLocale?: string | null;
  /** The raw Accept-Language header. */
  acceptLanguage?: string | null;
  /**
   * What localeForCountry() of ./countries returned for the visitor's country. It wins over
   * Accept-Language, but only when that header names at least one language (a crawler names none).
   */
  countryLocale?: string | null;
  /** What parseZoneHint() returned; used only when nothing above it gives an enabled locale. */
  zoneLocale?: string | null;
  enabled: ReadonlyArray<string>;
}
export declare function negotiate(input: NegotiateInput): { locale: AnyLocaleCode; source: LocaleSource };
export declare function matchLocale(tag: string | null | undefined): AnyLocaleCode | undefined;
export declare function parseAcceptLanguage(header: string | null | undefined): Array<{ tag: string; q: number }>;

export declare const LOCALE_COOKIE: 'bf_locale';
/** One year, in seconds. */
export declare const LOCALE_COOKIE_MAX_AGE: number;
export interface CookieTarget {
  /** Host name without a port. */
  hostname: string | null | undefined;
  secure: boolean;
}
export declare function cookieDomain(hostname: string | null | undefined): string | undefined;
export declare function localeCookieOptions(target: CookieTarget): {
  path: '/';
  maxAge: number;
  sameSite: 'lax';
  domain?: string;
  secure?: true;
};
export declare function serializeLocaleCookie(code: AnyLocaleCode, target: CookieTarget): string;
export declare function parseLocaleCookie(header: string | null | undefined): AnyLocaleCode | undefined;

/** Session cookie the website writes at a click on a link to the dashboard: the language it was showing. */
export declare const SITE_LOCALE_COOKIE: 'bf_site_locale';
export declare function serializeSiteLocaleCookie(code: AnyLocaleCode, target: CookieTarget): string;
export declare function parseSiteLocaleCookie(header: string | null | undefined): AnyLocaleCode | undefined;

/** Session cookie of the time zone fallback: a locale code, or "-" for "looked, nothing found". Never delete it from a server. */
export declare const ZONE_HINT_COOKIE: 'bf_tz_locale';
/** Takes a Cookie header or the bare cookie value; undefined unless it names an enabled locale. Never throws. */
export declare function parseZoneHint(
  cookieHeaderOrValue: string | null | undefined,
  enabled: ReadonlyArray<string>,
): AnyLocaleCode | undefined;
