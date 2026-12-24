'use strict';
// The compact zone -> locale form for the client-side fallback (used only when negotiate() answers
// `source: 'default'`). ZONE_LOCALES is { locale: "America/Bogota,Lima Europe/Madrid" }: zones grouped by
// area, only for mapped countries.

const ZONE_LOCALES = require('./data/zone-locale.json');

/** The table cut down to the enabled languages, to inline in a <head> script as JSON. */
function zoneLocalesFor(enabled) {
  return Object.fromEntries(Object.entries(ZONE_LOCALES).filter(([locale]) => enabled.includes(locale)));
}

/** Self-contained on purpose: `String(lookupZoneLocale)` can be inlined next to the table. */
function lookupZoneLocale(table, zone) {
  if (!zone) return undefined;
  var cut = zone.indexOf('/') + 1;
  for (var locale in table) {
    var areas = table[locale].split(' ');
    for (var i = 0; i < areas.length; i++) {
      var at = areas[i].indexOf('/') + 1;
      if (areas[i].slice(0, at) === zone.slice(0, cut) && areas[i].slice(at).split(',').indexOf(zone.slice(cut)) !== -1) return locale;
    }
  }
  return undefined;
}

function localeForTimeZone(zone, enabled) {
  return lookupZoneLocale(zoneLocalesFor(enabled), zone);
}

module.exports = { ZONE_LOCALES, zoneLocalesFor, lookupZoneLocale, localeForTimeZone };
