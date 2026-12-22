# @basefyio/i18n

The one place that knows which languages basefyio speaks: the locale registry, the enabled lists, language negotiation, the time zone fallback, the `bf_locale` cookie, the glossary and the style guides.

Plain CommonJS, JSON and hand-written `.d.ts` files, like `packages/ui`: no dependencies and no build step. It loads in Next.js (webpack and Turbopack, middleware included), vitest, jest and the NestJS build of `apps/platform-api`.

| Entry | Holds |
| --- | --- |
| `@basefyio/i18n` | `LOCALES`, `getLocale`, `isLocale`, `localeForPrefix`; `parseLocaleList`, `enabledLocales`; `negotiate`, `matchLocale`, `parseAcceptLanguage`; the cookie helpers |
| `@basefyio/i18n/zones` | `countryForTimeZone`, `localeForCountry`: the full table, old zone names included (12 KB, for servers and tests) |
| `@basefyio/i18n/zone-locales` | `localeForTimeZone`, `zoneLocalesFor`, `lookupZoneLocale`: zone to language, mapped countries only (2 KB, 1.2 KB gzipped), small enough to inline |
| `@basefyio/i18n/locales.json`, `/glossary.json`, `/style/<locale>.md` | The raw data |

## Choosing a language

`negotiate({ prefix, cookie, userLocale, acceptLanguage, enabled })` answers `{ locale, source }`. The order is URL prefix, cookie, signed-in user, `Accept-Language`, English. Only enabled languages can win. Traditional Chinese never becomes Simplified Chinese: browsers in Taiwan and Hong Kong send `zh-TW,zh;q=0.9,…`, so once a Traditional tag (`zh-TW`, `zh-HK`, `zh-MO`, any `Hant`) has been seen, a later bare `zh` is skipped. Explicit Simplified tags (`zh-CN`, `zh-SG`, any `Hans`) still match, and a bare `zh` with no Traditional tag before it is `zh-Hans`.

When `source` is `default` the browser may still use its time zone: `localeForTimeZone(zone, enabled)`. A country is mapped only where one of our languages clearly dominates its software. Multilingual and English-first markets stay English on purpose (India, Canada, Switzerland, Belgium, Luxembourg, Singapore, Taiwan, Hong Kong, the Emirates, Qatar, Lebanon, the Maghreb, Cameroon, Ukraine, Kazakhstan). Edit `data/country-locale.json`, then run `npm run build:zones`.

`I18N_SITE_LOCALES`, `I18N_APP_LOCALES`, `I18N_CONSOLE_LOCALES` and `I18N_EMAIL_LOCALES` are comma-separated runtime lists, `en` by default: `enabledLocales('site', process.env)`.

## Time zone data

`scripts/build-zones.mjs` reads `zone.tab` and `tzdata.zi` from `/usr/share/zoneinfo` (or `--tzdir`) and writes `data/zone-country.json` and `data/zone-locale.json`. It uses `zone.tab` and not `zone1970.tab`, because the newer file merges countries whose clocks agree since 1970: Stockholm is a link to Berlin there and Reykjavik a link to Abidjan. The header of the script has the details.

## Tests

```
npm --prefix packages/i18n test                          # node --test, no install
node packages/i18n/scripts/build-zones.mjs --check-locales
```
