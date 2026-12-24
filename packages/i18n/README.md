# @basefyio/i18n

The one place that knows which languages basefyio speaks: the locale registry, the enabled lists, language negotiation, the country and time zone fallbacks, the `bf_locale` and `bf_site_locale` cookies, the glossary and the style guides.

Plain CommonJS, JSON and hand-written `.d.ts` files, like `packages/ui`: no dependencies and no build step. It loads in Next.js (webpack and Turbopack, middleware included), vitest, jest and the NestJS build of `apps/platform-api`.

| Entry | Holds |
| --- | --- |
| `@basefyio/i18n` | `LOCALES`, `getLocale`, `isLocale`, `localeForPrefix`; `parseLocaleList`, `enabledLocales`; `negotiate`, `matchLocale`, `parseAcceptLanguage`; the cookie helpers; `ZONE_HINT_COOKIE`, `parseZoneHint` |
| `@basefyio/i18n/countries` | `localeForCountry`: country to language, mapped and enabled countries only (0.6 KB) |
| `@basefyio/i18n/zones` | `countryForTimeZone`: the full table, old zone names included (12 KB, for servers and tests) |
| `@basefyio/i18n/zone-locales` | `localeForTimeZone`, `zoneLocalesFor`, `lookupZoneLocale`: zone to language, mapped countries only (2 KB, 1.2 KB gzipped), small enough to inline |
| `@basefyio/i18n/zone-hint` | `zoneHintScript`: the inline `<head>` script of the time zone fallback (server side only) |
| `@basefyio/i18n/locales.json`, `/glossary.json`, `/style/<locale>.md` | The raw data |

## Choosing a language

`negotiate({ prefix, cookie, userLocale, siteLocale, countryLocale, acceptLanguage, zoneLocale, enabled })` answers `{ locale, source }`. The order is URL prefix, cookie, signed-in user, the language handed over by the website, country, `Accept-Language`, time zone hint, English. Only enabled languages can win. Traditional Chinese never becomes Simplified Chinese: browsers in Taiwan and Hong Kong send `zh-TW,zh;q=0.9,…`, so once a Traditional tag (`zh-TW`, `zh-HK`, `zh-MO`, any `Hant`) has been seen, a later bare `zh` is skipped. Explicit Simplified tags (`zh-CN`, `zh-SG`, any `Hans`) still match, and a bare `zh` with no Traditional tag before it is `zh-Hans`.

A host behind a CDN that sends the visitor's country passes `countryLocale: localeForCountry(country, enabled)` (the website). The country then wins over `Accept-Language`, wherever its language is enabled. A host that does not know the country passes none, and uses the browser's time zone when nothing else gave a language, see the next section (the dashboard). Both read `data/country-locale.json`, so they agree on every country in it. `ENGLISH_COUNTRIES` in `countries.cjs` adds the countries that lead to English; the zone tables leave them out, because English needs no lookup there.

The country counts only when `Accept-Language` names at least one language. Crawlers and monitors send none, or `*`, and get English wherever their address is. Simplified Chinese is not given to a reader whose list has a Traditional tag.

A country is mapped only where one of our languages clearly dominates its software. Multilingual and English-first markets stay English on purpose (India, Canada, Switzerland, Belgium, Luxembourg, Singapore, Taiwan, Hong Kong, the Emirates, Qatar, Lebanon, the Maghreb, Cameroon, Ukraine, Kazakhstan). Edit `data/country-locale.json`, then run `npm run build:zones`.

`I18N_SITE_LOCALES`, `I18N_AUTH_LOCALES` (the dashboard's sign-in pages), `I18N_APP_LOCALES`, `I18N_CONSOLE_LOCALES` and `I18N_EMAIL_LOCALES` are comma-separated runtime lists, `en` by default: `enabledLocales('site', process.env)`. No list opens another surface.

## The cookie and the account

`bf_locale` holds explicit choices only and is shared by every basefyio host; the language menus of the site and of the dashboard both write it with `serializeLocaleCookie`. The dashboard also keeps the choice on the account (`User.locale`), for other devices and for the mails. The choice made last wins: after sign-in the dashboard saves a cookie that changed since the two last agreed, and otherwise writes the account's language into the cookie. The rules are in `apps/admin-ui/lib/i18n/profile-sync.ts`.

## The language the website hands over

The website knows the visitor's country, the dashboard's hosts do not. So that a Turkish page does not lead to an English sign-in page, the website writes `bf_site_locale` when the reader follows a link to the dashboard, and the dashboard passes it to `negotiate` as `siteLocale` (`source: 'site'`).

- **The cookie** (`SITE_LOCALE_COOKIE`, `serializeSiteLocaleCookie`, `parseSiteLocaleCookie`): the locale code on screen and nothing else. It is a session cookie with `Path=/`, `SameSite=Lax`, `Secure` on https, and the same domain rule as `bf_locale`.
- **Written at the click**, never on page load, and only while the site has more than one language. The address of the link never names a language.
- **A guess, not a choice**: `bf_locale` and the saved language beat it, and it is never copied into `bf_locale`. The website passes no `siteLocale`, so it changes nothing there.
- **Only an enabled language wins**, as everywhere: a language that is off for the page's surface falls through.

## The time zone hint

A server cannot see the browser's time zone, so on a host without a country, when `source` is `default`, a small inline script looks it up, stores the answer in the `bf_tz_locale` cookie and reloads the page once. The next request carries the hint, and `negotiate` answers with `source: 'time-zone'`.

```js
import { enabledLocales, negotiate, parseZoneHint } from '@basefyio/i18n';
import { zoneHintScript } from '@basefyio/i18n/zone-hint';

const enabled = enabledLocales('site', process.env);
const { locale, source } = negotiate({
  prefix, cookie, userLocale, acceptLanguage, enabled,
  zoneLocale: parseZoneHint(cookieHeader, enabled), // the Cookie header or the bare cookie value
});
const script = zoneHintScript({ enabled }); // '' when there is nothing to look up: render no element

<html lang={locale} data-locale-source={source}>
  <head>{script && <script nonce={nonce} dangerouslySetInnerHTML={{ __html: script }} />}</head>
```

- **The page**: `data-locale-source` on `<html>` must hold the `source` of this very response. The script does nothing unless it is `default`. The app adds the CSP nonce, and places the script first in `<head>`, so the reload happens before anything is painted.
- **The cookie**: a locale code, or `-` for "looked, nothing found". It is a session cookie (no `Max-Age`, no `Expires`) with `Path=/`, `SameSite=Lax`, `Secure` on https, and the same domain rule as `bf_locale`. Only the script writes it. It is a guess, not a choice: never copy it into `bf_locale` or the user's saved locale.
- **The invariant**: no reload loop. The script stops when the cookie exists, whatever its value, and reloads only after reading back the cookie it has just written. After one run in a browser session either the cookie exists, so the script never runs again, or it did not stick, so the script never reloads.
- **Never delete or expire `bf_tz_locale` on a server**, not even when its value is unknown or disabled. `parseZoneHint` ignores such values, and deleting the cookie would remove the loop guard.
- **Caching**: a page whose language was negotiated must not be served from a shared cache that ignores the cookies and `Accept-Language`. The reload would get the same English page again (once, not in a loop).
- **One lookup for all hosts**: the cookie is shared across `*.basefyio.com` for the browser session, and so is a `-`. The website neither reads nor writes it. If the dashboard and the console have different languages enabled, the first host visited decides what is looked up.

## Time zone data

`scripts/build-zones.mjs` reads `zone.tab` and `tzdata.zi` from `/usr/share/zoneinfo` (or `--tzdir`) and writes `data/zone-country.json` and `data/zone-locale.json`. It uses `zone.tab` and not `zone1970.tab`, because the newer file merges countries whose clocks agree since 1970: Stockholm is a link to Berlin there and Reykjavik a link to Abidjan. The header of the script has the details.

## Tests

```
npm --prefix packages/i18n test                          # node --test, no install
node packages/i18n/scripts/build-zones.mjs --check-locales
```
