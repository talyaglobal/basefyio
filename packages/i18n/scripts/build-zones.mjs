#!/usr/bin/env node
// Generates data/zone-country.json and data/zone-locale.json from the tz database.
//   node scripts/build-zones.mjs [--tzdir /usr/share/zoneinfo]   needs zone.tab and tzdata.zi there
//   node scripts/build-zones.mjs --check-locales                 zone-locale.json matches its inputs
//
// zone.tab, not zone1970.tab, decides the country: zone1970.tab lists only zones whose clocks have
// differed since 1970, so Europe/Stockholm, Europe/Oslo and Europe/Copenhagen are links to
// Europe/Berlin there and Atlantic/Reykjavik is a link to Africa/Abidjan. Following those links
// would show German to Sweden and French to Iceland. zone.tab keeps one row per country.
// Legacy names (Asia/Calcutta, Europe/Kiev) come from the link lines of tzdata.zi, which holds
// the `backward` file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = (name) => path.join(PKG, 'data', name);
const readJson = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));

// Legacy names whose link target lies in another country than the place they name.
const COUNTRY_OF_ALIAS = {
  'Africa/Asmera': 'ER',
  'Africa/Timbuktu': 'ML',
  'America/Coral_Harbour': 'CA',
  'America/Virgin': 'VI',
  'Atlantic/Jan_Mayen': 'SJ',
  Iceland: 'IS',
  'Pacific/Johnston': 'UM',
  'Pacific/Ponape': 'FM',
  'Pacific/Truk': 'FM',
  'Pacific/Yap': 'FM',
};
// Clock rules, not places.
const NOT_A_PLACE = /^(?:Etc\/.*|CET|MET|EET|WET|EST|MST|HST|GMT.*|UTC|UCT|Universal|Greenwich|Zulu)$/;

function buildZoneCountry(tzdir) {
  const zones = {};
  for (const line of fs.readFileSync(path.join(tzdir, 'zone.tab'), 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [country, , zone] = line.split('\t');
    zones[zone] = country;
  }
  const zi = fs.readFileSync(path.join(tzdir, 'tzdata.zi'), 'utf8');
  const links = new Map(
    zi.split('\n').filter((l) => l.startsWith('L ')).map((l) => {
      const [, target, alias] = l.split(' ');
      return [alias, target];
    }),
  );
  const unresolved = [];
  for (const alias of links.keys()) {
    if (zones[alias] || NOT_A_PLACE.test(alias)) continue;
    let target = alias;
    while (!zones[target] && links.has(target)) target = links.get(target);
    const country = COUNTRY_OF_ALIAS[alias] ?? zones[target];
    if (country) zones[alias] = country;
    else unresolved.push(alias);
  }
  if (unresolved.length) throw new Error(`no country for: ${unresolved.join(', ')}`);
  const version = /^# version (\S+)/.exec(zi)?.[1]?.replace(/-.*$/, '') ?? 'unknown';
  const byCountry = {};
  for (const zone of Object.keys(zones).sort()) (byCountry[zones[zone]] ??= []).push(zone);
  const lines = Object.keys(byCountry).sort().map((c) => `    ${JSON.stringify(c)}: ${JSON.stringify(byCountry[c].join(' '))}`);
  return `{\n  "tzdb": ${JSON.stringify(version)},\n  "countries": {\n${lines.join(',\n')}\n  }\n}\n`;
}

/** Zone names per locale, grouped by area: "America/Bogota,Lima Europe/Madrid". */
function buildZoneLocale() {
  const { countries } = readJson('zone-country.json');
  const lines = Object.entries(readJson('country-locale.json')).map(([locale, list]) => {
    const areas = {};
    for (const zone of list.flatMap((c) => countries[c]?.split(' ') ?? []).sort()) {
      const cut = zone.indexOf('/');
      (areas[zone.slice(0, cut + 1)] ??= []).push(zone.slice(cut + 1));
    }
    return `  ${JSON.stringify(locale)}: ${JSON.stringify(Object.entries(areas).map(([a, z]) => a + z.join(',')).join(' '))}`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}

const args = process.argv.slice(2);
if (args.includes('--check-locales')) {
  if (fs.readFileSync(file('zone-locale.json'), 'utf8') !== buildZoneLocale()) {
    console.error('build-zones: data/zone-locale.json is stale; run npm run build:zones');
    process.exitCode = 1;
  } else console.log('build-zones: data/zone-locale.json is up to date');
} else {
  const at = args.indexOf('--tzdir');
  fs.writeFileSync(file('zone-country.json'), buildZoneCountry(at === -1 ? '/usr/share/zoneinfo' : args[at + 1]));
  fs.writeFileSync(file('zone-locale.json'), buildZoneLocale());
  console.log('build-zones: wrote data/zone-country.json and data/zone-locale.json');
}
