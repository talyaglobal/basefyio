'use strict';
// The full time zone -> country table (legacy names included). ./countries leads on to a language.
// For the browser use ./zone-locales, which holds only the zones that lead to a language.

const { countries, tzdb } = require('./data/zone-country.json');

const zoneCountry = new Map();
for (const [country, zones] of Object.entries(countries)) {
  for (const zone of zones.split(' ')) zoneCountry.set(zone, country);
}

/** ISO 3166 country of an IANA zone name, old or new. */
function countryForTimeZone(zone) {
  return zoneCountry.get(zone);
}

module.exports = { TZDB_VERSION: tzdb, countryForTimeZone };
