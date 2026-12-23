// Run: node --test packages/i18n/test/i18n.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  LOCALES, LOCALE_CODES, PSEUDO_LOCALE, isLocale, getLocale, localeForPrefix, parseLocaleList, enabledLocales,
  matchLocale, parseAcceptLanguage, negotiate, cookieDomain, serializeLocaleCookie, parseLocaleCookie, localeCookieOptions,
  ZONE_HINT_COOKIE, parseZoneHint, SITE_LOCALE_COOKIE, serializeSiteLocaleCookie, parseSiteLocaleCookie,
} from '@basefyio/i18n';
import { ENGLISH_COUNTRIES, localeForCountry } from '@basefyio/i18n/countries';
import { countryForTimeZone } from '@basefyio/i18n/zones';
import { ZONE_LOCALES, zoneLocalesFor, lookupZoneLocale, localeForTimeZone } from '@basefyio/i18n/zone-locales';
import { zoneHintScript } from '@basefyio/i18n/zone-hint';

const ALL = LOCALE_CODES;

test('registry: 13 languages, unique codes and prefixes, valid Intl locales, one style guide each', () => {
  assert.deepEqual(ALL, ['en', 'tr', 'es', 'pt-BR', 'fr', 'de', 'ru', 'zh-Hans', 'ja', 'ko', 'hi', 'id', 'ar']);
  assert.deepEqual(LOCALES.map((l) => l.prefix), [null, 'tr', 'es', 'pt', 'fr', 'de', 'ru', 'zh', 'ja', 'ko', 'hi', 'id', 'ar']);
  assert.deepEqual(LOCALES.filter((l) => l.dir === 'rtl').map((l) => l.code), ['ar']);
  for (const l of LOCALES) {
    assert.equal(Intl.getCanonicalLocales(l.code)[0], l.code);
    assert.deepEqual(Intl.NumberFormat.supportedLocalesOf(l.intl), [l.intl]);
    assert.match(l.og, /^[a-z]{2}_[A-Z]{2}$/);
    assert.ok(fs.existsSync(new URL(`../style/${l.code}.md`, import.meta.url)), `style guide for ${l.code}`);
  }
  assert.equal(new Intl.NumberFormat(getLocale('ar').intl).format(12), '12');
});

test('registry lookups; the pseudo-locale is never offered', () => {
  assert.equal(getLocale('PT-br').code, 'pt-BR');
  assert.equal(getLocale('en-xa'), PSEUDO_LOCALE);
  assert.equal(getLocale('xx'), undefined);
  assert.equal(getLocale(undefined), undefined);
  assert.equal(isLocale('zh-Hans'), true);
  for (const bad of ['en-XA', 'zh-hans', 'constructor', '', null, 3]) assert.equal(isLocale(bad), false);
  assert.equal(localeForPrefix('pt'), 'pt-BR');
  for (const bad of ['en', 'pt-BR', 'pricing', '', undefined]) assert.equal(localeForPrefix(bad), undefined);
});

test('enabled lists: default en, unknown ignored, en always first, registry order', () => {
  assert.deepEqual(parseLocaleList(undefined), ['en']);
  assert.deepEqual(parseLocaleList(''), ['en']);
  assert.deepEqual(parseLocaleList(' de, TR ,xx,,tr'), ['en', 'tr', 'de']);
  assert.deepEqual(parseLocaleList('en-XA,tr'), ['en', 'tr']);
  assert.deepEqual(parseLocaleList('en-XA,tr', { allowPseudo: true }), ['en', 'tr', 'en-XA']);
  const env = { I18N_SITE_LOCALES: 'tr', I18N_AUTH_LOCALES: 'ja', I18N_APP_LOCALES: 'es', I18N_CONSOLE_LOCALES: 'fr', I18N_EMAIL_LOCALES: 'de' };
  assert.deepEqual(['site', 'auth', 'app', 'console', 'email'].map((s) => enabledLocales(s, env)[1]), ['tr', 'ja', 'es', 'fr', 'de']);
  assert.deepEqual(enabledLocales('site', {}), ['en']);
  // One switch never opens another surface.
  assert.deepEqual(enabledLocales('app', { I18N_AUTH_LOCALES: 'en,tr' }), ['en']);
  assert.deepEqual(enabledLocales('auth', { I18N_APP_LOCALES: 'en,tr' }), ['en']);
  assert.throws(() => enabledLocales('toString', env), /unknown i18n surface/);
});

test('matchLocale maps variants and keeps Traditional Chinese apart', () => {
  const cases = {
    'pt-PT': 'pt-BR', pt: 'pt-BR', 'es-419': 'es', 'es-MX': 'es', 'en-GB': 'en', 'de-CH': 'de', 'ar-EG': 'ar', in: 'id',
    zh: 'zh-Hans', 'zh-CN': 'zh-Hans', 'zh-SG': 'zh-Hans', 'zh-Hans': 'zh-Hans', 'zh-Hans-HK': 'zh-Hans', zh_CN: 'zh-Hans',
    'tr-u-nu-latn': 'tr', 'zh-CN-u-co-pinyin': 'zh-Hans', 'cmn-Hans-CN': 'zh-Hans',
  };
  for (const [tag, code] of Object.entries(cases)) assert.equal(matchLocale(tag), code, tag);
  for (const tag of ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-CN', 'yue', 'pl', '*', '', undefined]) assert.equal(matchLocale(tag), undefined, String(tag));
});

test('Accept-Language: q-values, order, zero and malformed parts', () => {
  assert.deepEqual(parseAcceptLanguage('de;q=0.5, tr-TR, en;q=0.9').map((e) => e.tag), ['tr-TR', 'en', 'de']);
  assert.deepEqual(parseAcceptLanguage('fr;q=0.8,de;q=0.8').map((e) => e.tag), ['fr', 'de']);
  assert.deepEqual(parseAcceptLanguage('tr;q=0, *;q=0.5, <script>, es;q=abc, fr;q=7'), []);
  assert.deepEqual(parseAcceptLanguage(undefined), []);
});

test('negotiate follows prefix, cookie, user, Accept-Language, default', () => {
  const all = { prefix: 'tr', cookie: 'de', userLocale: 'fr', acceptLanguage: 'es', enabled: ALL };
  const steps = [
    [{}, 'tr', 'prefix'], [{ prefix: null }, 'de', 'cookie'], [{ prefix: null, cookie: null }, 'fr', 'user'],
    [{ prefix: null, cookie: null, userLocale: null }, 'es', 'accept-language'],
    [{ prefix: null, cookie: null, userLocale: null, acceptLanguage: 'pl' }, 'en', 'default'],
  ];
  for (const [change, locale, source] of steps) assert.deepEqual(negotiate({ ...all, ...change }), { locale, source });
  assert.deepEqual(negotiate({ enabled: ['en'] }), { locale: 'en', source: 'default' });
  assert.deepEqual(negotiate({ prefix: 'pricing', enabled: ALL }), { locale: 'en', source: 'default' });
});

test('negotiate: a language that is off falls through at every step', () => {
  const enabled = ['en', 'es'];
  assert.deepEqual(negotiate({ prefix: 'tr', cookie: 'de', userLocale: 'fr', acceptLanguage: 'ja,es;q=0.4', enabled }), { locale: 'es', source: 'accept-language' });
  assert.deepEqual(negotiate({ acceptLanguage: 'tr,en;q=0.5', enabled }), { locale: 'en', source: 'accept-language' });
  assert.deepEqual(negotiate({ acceptLanguage: 'tr', enabled }), { locale: 'en', source: 'default' });
  assert.deepEqual(negotiate({ acceptLanguage: 'zh-TW,en;q=0.8', enabled: ALL }), { locale: 'en', source: 'accept-language' });
  assert.deepEqual(negotiate({ cookie: 'en', acceptLanguage: 'tr', enabled: ALL }), { locale: 'en', source: 'cookie' });
  assert.deepEqual(negotiate({ cookie: 'en-XA', enabled: ALL }), { locale: 'en', source: 'default' });
});

test('negotiate: Traditional Chinese does not fall into Simplified through the bare zh fallback', () => {
  const cases = [
    ['zh-TW', 'en', 'default'],
    ['zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7', 'en', 'accept-language'],
    ['zh-HK,zh;q=0.9', 'en', 'default'],
    ['zh-Hant-TW,zh;q=0.8', 'en', 'default'],
    ['zh-MO,ZH;q=0.9', 'en', 'default'],
    ['zh,en;q=0.8', 'zh-Hans', 'accept-language'],
    ['zh-CN,zh;q=0.9,en;q=0.8', 'zh-Hans', 'accept-language'],
    ['zh-TW,zh-CN;q=0.9,en;q=0.5', 'zh-Hans', 'accept-language'],
    ['zh-TW,zh-SG;q=0.9', 'zh-Hans', 'accept-language'],
    ['zh-Hans-HK,zh;q=0.9', 'zh-Hans', 'accept-language'],
    ['zh,zh-TW;q=0.9', 'zh-Hans', 'accept-language'],
  ];
  for (const [acceptLanguage, locale, source] of cases) {
    assert.deepEqual(negotiate({ acceptLanguage, enabled: ALL }), { locale, source }, acceptLanguage);
  }
});

test('zones to countries, with the names browsers still report', () => {
  const cases = {
    'Asia/Calcutta': 'IN', 'Asia/Kolkata': 'IN', 'Europe/Kiev': 'UA', 'Europe/Kyiv': 'UA', 'Asia/Istanbul': 'TR', 'Europe/Istanbul': 'TR', Turkey: 'TR',
    'America/Buenos_Aires': 'AR', 'Asia/Saigon': 'VN', 'Asia/Rangoon': 'MM', 'America/Godthab': 'GL', 'Asia/Katmandu': 'NP', 'US/Pacific': 'US',
    // Links to another country in the merged tz data; each must keep its own.
    'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO', 'Europe/Copenhagen': 'DK', 'Europe/Amsterdam': 'NL', 'Atlantic/Reykjavik': 'IS', Iceland: 'IS',
    'Asia/Kuwait': 'KW', 'Asia/Phnom_Penh': 'KH', 'America/Coral_Harbour': 'CA', 'America/Virgin': 'VI', 'Atlantic/Jan_Mayen': 'SJ',
  };
  for (const [zone, country] of Object.entries(cases)) assert.equal(countryForTimeZone(zone), country, zone);
  for (const zone of ['UTC', 'Etc/GMT', 'EST', 'CET', 'Nowhere/City', '', undefined]) assert.equal(countryForTimeZone(zone), undefined, String(zone));
  const unknown = Intl.supportedValuesOf('timeZone').filter((z) => z.includes('/') && !z.startsWith('Etc/') && !countryForTimeZone(z));
  // A runtime with newer tz data may know a zone or two more; a longer list means the table is stale.
  assert.ok(unknown.length <= 3, `rerun npm run build:zones, unknown: ${unknown.join(', ')}`);
});

test('zones to languages: dominant languages only', () => {
  const cases = {
    'Europe/Istanbul': 'tr', 'Asia/Istanbul': 'tr', Turkey: 'tr', 'America/Mexico_City': 'es', 'America/Buenos_Aires': 'es', 'America/Argentina/Ushuaia': 'es',
    'America/Sao_Paulo': 'pt-BR', 'Europe/Lisbon': 'pt-BR', 'Africa/Dakar': 'fr', 'Europe/Paris': 'fr', 'Europe/Vienna': 'de', 'Europe/Minsk': 'ru',
    'Asia/Shanghai': 'zh-Hans', PRC: 'zh-Hans', 'Asia/Tokyo': 'ja', 'Asia/Seoul': 'ko', 'Asia/Jakarta': 'id', 'Africa/Cairo': 'ar', 'Asia/Riyadh': 'ar',
  };
  for (const [zone, locale] of Object.entries(cases)) assert.equal(localeForTimeZone(zone, ALL), locale, zone);
  for (const zone of ['Asia/Kolkata', 'Asia/Calcutta', 'America/Toronto', 'Europe/Zurich', 'Europe/Brussels', 'Asia/Singapore', 'Asia/Taipei', 'Asia/Hong_Kong',
    'Europe/Kiev', 'Europe/Stockholm', 'Atlantic/Reykjavik', 'America/New_York', 'Europe/London', 'UTC', 'Istanbul', 'Europe/', '', undefined]) {
    assert.equal(localeForTimeZone(zone, ALL), undefined, String(zone));
  }
  assert.equal(localeForTimeZone('Europe/Istanbul', ['en', 'es']), undefined);
  assert.deepEqual(Object.keys(zoneLocalesFor(['en', 'tr'])), ['tr']);
});

test('localeForCountry: any case, mapped and enabled countries only, never throws', () => {
  for (const [country, locale] of [['TR', 'tr'], ['tr', 'tr'], [' Tr ', 'tr'], ['BR', 'pt-BR'], ['AT', 'de'], ['CN', 'zh-Hans'], ['PR', 'es'], ['US', 'en'], ['gb', 'en']]) {
    assert.equal(localeForCountry(country, ALL), locale, country);
  }
  // Unknown and Tor in Cloudflare's header, countries that stay English on purpose, garbage.
  for (const none of ['XX', 'T1', 'IN', 'CH', 'CA', 'TW', 'HK', '', 'TUR', 'TR,DE', 'constructor', '__proto__', null, undefined, 7, {}]) {
    assert.equal(localeForCountry(none, ALL), undefined, String(none));
  }
  assert.equal(localeForCountry('TR', ['en', 'de']), undefined);
  assert.equal(localeForCountry('TR', undefined), undefined);
});

test('a zone and its country lead to the same language, except in the countries listed as English', () => {
  const { countries } = JSON.parse(fs.readFileSync(new URL('../data/zone-country.json', import.meta.url), 'utf8'));
  let mapped = 0;
  for (const [country, zones] of Object.entries(countries)) for (const zone of zones.split(' ')) {
    const locale = localeForCountry(country, ALL);
    // English is what a page without a zone hint shows, so the zone tables name no zone for it.
    if (ENGLISH_COUNTRIES.includes(country)) {
      assert.deepEqual([locale, localeForTimeZone(zone, ALL)], ['en', undefined], `${zone} in ${country}`);
      continue;
    }
    assert.notEqual(locale, 'en', country);
    assert.equal(localeForTimeZone(zone, ALL), locale, `${zone} in ${country}`);
    if (locale) mapped += 1;
  }
  assert.ok(mapped > 100, String(mapped));
  // The other way round: a country without a zone would have a language here and none there.
  const listed = JSON.parse(fs.readFileSync(new URL('../data/country-locale.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.values(listed).flat().filter((c) => !countries[c] || ENGLISH_COUNTRIES.includes(c)), []);
});

test('the compact table agrees with the full tables, stays small, and its lookup can be inlined', () => {
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    assert.equal(lookupZoneLocale(ZONE_LOCALES, zone), localeForCountry(countryForTimeZone(zone), ALL.filter((l) => l !== 'en')), zone);
  }
  assert.ok(JSON.stringify(ZONE_LOCALES).length < 2500);
  const inlined = new Function('t', 'z', `return (${String(lookupZoneLocale)})(t, z)`);
  assert.equal(inlined(ZONE_LOCALES, 'America/Bogota'), 'es');
});

test('cookie domain matches getRootDomain() of the dashboard', () => {
  for (const h of ['basefyio.com', 'www.basefyio.com', 'app.basefyio.com', 'DOCS.basefyio.com']) assert.equal(cookieDomain(h), '.basefyio.com');
  for (const h of ['localhost', '127.0.0.1', '192.168.1.5', '::1', 'intranet', '', undefined]) assert.equal(cookieDomain(h), undefined);
});

test('cookie: serialise and parse', () => {
  assert.equal(
    serializeLocaleCookie('pt-BR', { hostname: 'app.basefyio.com', secure: true }),
    'bf_locale=pt-BR; Path=/; Max-Age=31536000; SameSite=Lax; Domain=.basefyio.com; Secure',
  );
  assert.equal(serializeLocaleCookie('en', { hostname: 'localhost', secure: false }), 'bf_locale=en; Path=/; Max-Age=31536000; SameSite=Lax');
  assert.throws(() => serializeLocaleCookie('x; Domain=evil', { hostname: 'localhost', secure: false }), /unknown locale/);
  assert.deepEqual(localeCookieOptions({ hostname: 'localhost', secure: false }), { path: '/', maxAge: 31536000, sameSite: 'lax' });
  assert.equal(parseLocaleCookie('a=1; bf_locale=zh-Hans; b=2'), 'zh-Hans');
  assert.equal(parseLocaleCookie('bf_locale=junk; bf_locale=TR'), 'tr');
  for (const h of ['xbf_locale=tr', 'bf_locale=', 'bf_locale', '', undefined]) assert.equal(parseLocaleCookie(h), undefined);
});

test('negotiate: the time zone hint comes after Accept-Language and before the default', () => {
  const hint = (more) => negotiate({ zoneLocale: 'tr', enabled: ALL, ...more });
  assert.deepEqual(hint({}), { locale: 'tr', source: 'time-zone' });
  assert.deepEqual(hint({ acceptLanguage: 'pl' }), { locale: 'tr', source: 'time-zone' });
  assert.deepEqual(hint({ acceptLanguage: 'pl,en;q=0.5' }), { locale: 'en', source: 'accept-language' });
  assert.deepEqual(hint({ acceptLanguage: 'de' }), { locale: 'de', source: 'accept-language' });
  assert.deepEqual(hint({ userLocale: 'fr' }), { locale: 'fr', source: 'user' });
  assert.deepEqual(hint({ cookie: 'en' }), { locale: 'en', source: 'cookie' });
  assert.deepEqual(hint({ prefix: 'es' }), { locale: 'es', source: 'prefix' });
  assert.deepEqual(hint({ enabled: ['en', 'de'] }), { locale: 'en', source: 'default' });
  for (const zoneLocale of ['-', 'xx', '', null, undefined]) assert.deepEqual(hint({ zoneLocale }), { locale: 'en', source: 'default' });
});

test('negotiate: the country comes after the choices of the reader and before Accept-Language', () => {
  const from = (more) => negotiate({ countryLocale: 'tr', acceptLanguage: 'en-US,en;q=0.9', enabled: ALL, ...more });
  assert.deepEqual(from({}), { locale: 'tr', source: 'country' });
  for (const acceptLanguage of ['pl', 'de', 'tr', 'zh-TW']) assert.deepEqual(from({ acceptLanguage }), { locale: 'tr', source: 'country' }, acceptLanguage);
  assert.deepEqual(from({ countryLocale: 'en', acceptLanguage: 'tr' }), { locale: 'en', source: 'country' });
  assert.deepEqual(from({ zoneLocale: 'de' }), { locale: 'tr', source: 'country' });
  assert.deepEqual(from({ userLocale: 'fr' }), { locale: 'fr', source: 'user' });
  assert.deepEqual(from({ cookie: 'en' }), { locale: 'en', source: 'cookie' });
  assert.deepEqual(from({ prefix: 'es' }), { locale: 'es', source: 'prefix' });
  // Its language is switched off, or there is none: the browser decides, then the hint, then English.
  assert.deepEqual(from({ enabled: ['en', 'de'], acceptLanguage: 'de' }), { locale: 'de', source: 'accept-language' });
  assert.deepEqual(from({ enabled: ['en', 'de'], acceptLanguage: 'pl' }), { locale: 'en', source: 'default' });
  for (const countryLocale of ['xx', '', null, undefined]) {
    assert.deepEqual(from({ countryLocale }), { locale: 'en', source: 'accept-language' });
    assert.deepEqual(from({ countryLocale, acceptLanguage: 'pl', zoneLocale: 'de' }), { locale: 'de', source: 'time-zone' });
  }
});

test('negotiate: a request that names no language is English whatever its country', () => {
  for (const acceptLanguage of [undefined, null, '', '*', '*;q=0.5', 'tr;q=0', '<script>']) {
    assert.deepEqual(negotiate({ countryLocale: 'tr', acceptLanguage, enabled: ALL }), { locale: 'en', source: 'default' }, String(acceptLanguage));
  }
  // The time zone hint is not bound to the header: only a browser that ran the script has it.
  assert.deepEqual(negotiate({ countryLocale: 'tr', zoneLocale: 'de', enabled: ALL }), { locale: 'de', source: 'time-zone' });
});

test('negotiate: Traditional Chinese readers in China are not given Simplified Chinese', () => {
  const inChina = (acceptLanguage) => negotiate({ countryLocale: 'zh-Hans', acceptLanguage, enabled: ALL });
  for (const header of ['zh-TW', 'zh-TW,zh;q=0.9', 'pl,ZH-hk;q=0.5', 'zh-MO', 'zh-Hant', 'zh-hant-CN']) assert.deepEqual(inChina(header), { locale: 'en', source: 'default' }, header);
  assert.deepEqual(inChina('pl'), { locale: 'zh-Hans', source: 'country' });
  assert.deepEqual(inChina('zh-Hans-HK'), { locale: 'zh-Hans', source: 'country' });
  // Refused, so their own list decides, in its order.
  assert.deepEqual(inChina('zh-TW,ja;q=0.5'), { locale: 'ja', source: 'accept-language' });
  assert.deepEqual(inChina('zh-TW,zh-CN;q=0.5'), { locale: 'zh-Hans', source: 'accept-language' });
});

test('parseZoneHint: header or bare value, enabled codes only, never throws', () => {
  assert.equal(ZONE_HINT_COOKIE, 'bf_tz_locale');
  assert.equal(parseZoneHint('tr', ALL), 'tr');
  assert.equal(parseZoneHint('a=1; bf_tz_locale=zh-Hans; bf_locale=de', ALL), 'zh-Hans');
  assert.equal(parseZoneHint('bf_tz_locale=-; bf_tz_locale=pt-BR', ALL), 'pt-BR');
  assert.equal(parseZoneHint('bf_tz_locale=tr', ['en', 'de']), undefined);
  assert.equal(parseZoneHint('tr', ['en', 'de']), undefined);
  for (const bad of ['-', 'bf_tz_locale=-', 'bf_tz_locale=', 'bf_tz_locale', 'xbf_tz_locale=tr', 'bf_locale=tr', 'tr; de', 'a=b=tr', 'xx', '__proto__', '%E0%A4%A', ';;==', '', null, undefined, 7, {}, Symbol('tr')]) {
    assert.equal(parseZoneHint(bad, ALL), undefined, String(bad));
  }
  assert.equal(parseZoneHint('tr', undefined), undefined);
});

/** Runs the emitted script in a fake browser. `jar` outlives one page load, like a browser session. */
function runHint({ enabled = ALL, script = zoneHintScript({ enabled }), source = 'default', zone, jar = new Map(), url = 'https://app.basefyio.com/', dropWrites = false, ...navigator }) {
  const { hostname, protocol } = new URL(url);
  const writes = [];
  let reloads = 0;
  vm.runInNewContext(script, {
    document: {
      documentElement: { getAttribute: (name) => (name === 'data-locale-source' ? source : null) },
      get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); },
      set cookie(text) {
        writes.push(text);
        const [name, value] = text.split(';')[0].split('=');
        if (!dropWrites) jar.set(name, value);
      },
    },
    navigator: { cookieEnabled: true, language: 'pl', languages: ['pl'], ...navigator },
    location: { hostname, protocol, reload: () => { reloads += 1; } },
    Intl: { DateTimeFormat() { if (zone instanceof Error) throw zone; return { resolvedOptions: () => ({ timeZone: zone }) }; } },
  });
  return { writes, reloads, value: jar.get(ZONE_HINT_COOKIE), jar };
}

test('hint script: a mapped zone stores the locale and reloads once per session', () => {
  const first = runHint({ zone: 'Europe/Istanbul' });
  assert.deepEqual(first.writes, ['bf_tz_locale=tr; Path=/; SameSite=Lax; Domain=.basefyio.com; Secure']);
  assert.equal(first.reloads, 1);
  // Worst case: the server ignored the hint and still says "default".
  const second = runHint({ zone: 'Europe/Istanbul', jar: first.jar });
  assert.deepEqual([second.writes, second.reloads], [[], 0]);
  assert.equal(runHint({ zone: 'Asia/Istanbul' }).value, 'tr');
  // Other cookies, one with a similar name, neither block the script nor confuse the read-back.
  const others = runHint({ zone: 'Europe/Istanbul', jar: new Map([['xbf_tz_locale', 'tr'], ['a', '1']]) });
  assert.deepEqual([others.value, others.reloads], ['tr', 1]);
});

test('hint script: every reason not to reload', () => {
  for (const source of ['prefix', 'cookie', 'user', 'accept-language', 'country', 'time-zone', null]) {
    const r = runHint({ zone: 'Europe/Istanbul', source });
    assert.deepEqual([r.writes, r.reloads], [[], 0], String(source));
  }
  for (const value of ['-', '', 'junk', 'de']) {
    const r = runHint({ zone: 'Europe/Istanbul', jar: new Map([['a', '1'], [ZONE_HINT_COOKIE, value]]) });
    assert.deepEqual([r.writes, r.reloads], [[], 0], `cookie "${value}"`);
  }
  const off = runHint({ zone: 'Europe/Istanbul', cookieEnabled: false });
  assert.deepEqual([off.writes, off.reloads], [[], 0]);
  const dropped = runHint({ zone: 'Europe/Istanbul', dropWrites: true });
  assert.deepEqual([dropped.writes.length, dropped.value, dropped.reloads], [1, undefined, 0]);
  const similar = runHint({ zone: 'Europe/Istanbul', dropWrites: true, jar: new Map([['xbf_tz_locale', 'tr']]) });
  assert.equal(similar.reloads, 0);
  for (const zone of ['America/New_York', 'UTC', '', undefined, new Error('no Intl')]) {
    const r = runHint({ zone });
    assert.deepEqual([r.value, r.reloads], ['-', 0], String(zone));
  }
  const disabled = runHint({ zone: 'Europe/Istanbul', enabled: ['en', 'de'] });
  assert.deepEqual([disabled.value, disabled.reloads], ['-', 0]);
  // document.cookie throws in a sandboxed frame; the script must stay silent.
  const context = {
    document: { documentElement: { getAttribute: () => 'default' }, get cookie() { throw new Error('SecurityError'); } },
    navigator: {}, location: { hostname: 'localhost', protocol: 'http:', reload: () => assert.fail('reloaded') },
  };
  assert.doesNotThrow(() => vm.runInNewContext(zoneHintScript({ enabled: ALL }), context));
});

test('hint script: Traditional Chinese readers are not sent to Simplified Chinese', () => {
  const zone = 'Asia/Shanghai';
  for (const languages of [['zh-TW', 'zh'], ['pl', 'ZH-hk'], ['zh-MO'], ['zh-Hant'], ['zh-hant-CN']]) {
    const r = runHint({ zone, languages });
    assert.deepEqual([r.value, r.reloads], ['-', 0], languages.join());
  }
  assert.equal(runHint({ zone, languages: undefined, language: 'zh-TW' }).value, '-');
  for (const languages of [['pl'], ['zh-Hans-HK'], undefined]) {
    const r = runHint({ zone, languages });
    assert.deepEqual([r.value, r.reloads], ['zh-Hans', 1], String(languages));
  }
  assert.equal(runHint({ zone: 'Europe/Istanbul', languages: ['zh-TW'] }).value, 'tr');
});

test('hint script: cookie attributes follow the bf_locale rules', () => {
  const written = (url) => runHint({ zone: 'Europe/Istanbul', url }).writes[0];
  assert.equal(written('http://localhost:3000/'), 'bf_tz_locale=tr; Path=/; SameSite=Lax');
  assert.equal(written('http://app.basefyio.com/'), 'bf_tz_locale=tr; Path=/; SameSite=Lax; Domain=.basefyio.com');
  for (const host of ['basefyio.com', 'www.basefyio.com', 'a.b.basefyio.com', 'localhost', 'intranet', '127.0.0.1', '192.168.1.5', '[::1]', '[::ffff:1.2.3.4]']) {
    const domain = cookieDomain(host);
    assert.equal(written(`https://${host}/`), `bf_tz_locale=tr; Path=/; SameSite=Lax${domain ? `; Domain=${domain}` : ''}; Secure`, host);
  }
});

test('hint script: same lookup as the package, safe to inline, small, empty when pointless', () => {
  const script = zoneHintScript({ enabled: ALL });
  for (const zone of [...Intl.supportedValuesOf('timeZone'), 'Turkey', 'PRC', 'Istanbul', 'Europe/', 'America/Argentina/Ushuaia']) {
    assert.equal(runHint({ zone, script }).value, localeForTimeZone(zone, ALL) ?? '-', zone);
  }
  for (const enabled of [ALL, ['en', 'tr', 'de']]) {
    const text = zoneHintScript({ enabled });
    assert.doesNotMatch(text, /<\/|<!--|-->|<script|[^\x20-\x7e]/i);
    assert.doesNotMatch(text, /=>|`|\b(?:let|const)\b|\?\.|\?\?/);
  }
  assert.ok(script.length < 3500, `${script.length} bytes`);
  assert.doesNotMatch(zoneHintScript({ enabled: ['en', 'tr'] }), /Berlin|Shanghai/);
  // Hindi is enabled but no zone leads to it (India stays English), so there is nothing to look up.
  for (const enabled of [['en'], [], ['en', 'en-XA'], ['en', 'hi']]) assert.equal(zoneHintScript({ enabled }), '', enabled.join());
});

test("negotiate: the site's language stands after the choice and the account, before everything guessed", () => {
  const from = (more) => negotiate({ siteLocale: 'tr', countryLocale: 'de', acceptLanguage: 'en-US,en;q=0.9', zoneLocale: 'ja', enabled: ALL, ...more });
  assert.deepEqual(from({}), { locale: 'tr', source: 'site' });
  assert.deepEqual(from({ cookie: 'en' }), { locale: 'en', source: 'cookie' });
  assert.deepEqual(from({ userLocale: 'fr' }), { locale: 'fr', source: 'user' });
  assert.deepEqual(from({ siteLocale: 'en', acceptLanguage: 'tr' }), { locale: 'en', source: 'site' });
  // A language that is off, or no language, changes nothing.
  for (const siteLocale of ['tr', 'xx', '', null, undefined]) {
    assert.deepEqual(from({ siteLocale, countryLocale: null, enabled: ['en'] }), { locale: 'en', source: 'accept-language' }, String(siteLocale));
  }
});

test('bf_site_locale: a session cookie on the shared domain that holds a language and nothing else', () => {
  assert.equal(SITE_LOCALE_COOKIE, 'bf_site_locale');
  assert.equal(serializeSiteLocaleCookie('tr', { hostname: 'docs.basefyio.com', secure: true }), 'bf_site_locale=tr; Path=/; SameSite=Lax; Domain=.basefyio.com; Secure');
  assert.equal(serializeSiteLocaleCookie('pt-BR', { hostname: 'localhost', secure: false }), 'bf_site_locale=pt-BR; Path=/; SameSite=Lax');
  assert.throws(() => serializeSiteLocaleCookie('xx', { hostname: 'localhost', secure: false }), /unknown locale/);
  assert.equal(parseSiteLocaleCookie('bf_locale=de; bf_site_locale=tr'), 'tr');
  assert.equal(parseLocaleCookie('bf_site_locale=tr'), undefined);
  for (const bad of ['', undefined, 'bf_site_locale=xx', 'bf_site_locale=', 'x_bf_site_locale=tr', 'bf_locale=tr']) assert.equal(parseSiteLocaleCookie(bad), undefined);
});
