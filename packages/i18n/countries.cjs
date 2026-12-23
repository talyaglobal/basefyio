'use strict';
// The language of a country. The one lookup of data/country-locale.json, which the zone tables are
// built from too. Small, so a middleware can load it.

const localeCountries = require('./data/country-locale.json');

// Countries whose software is plainly English. Not in country-locale.json: the zone tables are built from
// it, and a zone that led to "en" would make the script of ./zone-hint reload a page that is English
// already. Multilingual and English-first markets (Canada, India, Singapore) are in neither list, so the
// reader's browser decides there.
const ENGLISH_COUNTRIES = ['US', 'GB', 'IE', 'AU', 'NZ'];

const countryLocale = new Map(ENGLISH_COUNTRIES.map((country) => [country, 'en']));
for (const [locale, list] of Object.entries(localeCountries)) {
  for (const country of list) countryLocale.set(country, locale);
}

/**
 * The language of an ISO 3166 country code (any case), only where one of ours clearly dominates its
 * software and only when it is enabled. Everything else gives undefined, the "unknown" (XX) and Tor
 * (T1) codes of a CDN's country header included; it never throws.
 */
function localeForCountry(country, enabled) {
  if (typeof country !== 'string' || !Array.isArray(enabled)) return undefined;
  const locale = countryLocale.get(country.trim().toUpperCase());
  return locale !== undefined && enabled.includes(locale) ? locale : undefined;
}

module.exports = { ENGLISH_COUNTRIES, localeForCountry };
