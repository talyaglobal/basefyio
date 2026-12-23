'use strict';
// The full time zone -> country table (legacy names included) and the country -> locale table.
// For the browser use ./zone-locales, which holds only the zones that lead to a language.

const { countries, tzdb } = require('./data/zone-country.json');
const localeCountries = require('./data/country-locale.json');

const zoneCountry = new Map();
for (const [country, zones] of Object.entries(countries)) {
  for (const zone of zones.split(' ')) zoneCountry.set(zone, country);
}
const countryLocale = new Map();
for (const [locale, list] of Object.entries(localeCountries)) {
  for (const country of list) countryLocale.set(country, locale);
}

/** ISO 3166 country of an IANA zone name, old or new. */
function countryForTimeZone(zone) {
  return zoneCountry.get(zone);
}

/** The language of a country, only where one of ours clearly dominates its software. */
function localeForCountry(country) {
  return countryLocale.get(country);
}

module.exports = { TZDB_VERSION: tzdb, countryForTimeZone, localeForCountry };
