// Run: node --test packages/i18n/test/i18n.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LOCALES, LOCALE_CODES, PSEUDO_LOCALE, isLocale, getLocale, localeForPrefix, parseLocaleList, enabledLocales,
  matchLocale, parseAcceptLanguage, negotiate, cookieDomain, serializeLocaleCookie, parseLocaleCookie, localeCookieOptions,
} from '@basefyio/i18n';
import { countryForTimeZone, localeForCountry } from '@basefyio/i18n/zones';
import { ZONE_LOCALES, zoneLocalesFor, lookupZoneLocale, localeForTimeZone } from '@basefyio/i18n/zone-locales';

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
  const env = { I18N_SITE_LOCALES: 'tr', I18N_APP_LOCALES: 'es', I18N_CONSOLE_LOCALES: 'fr', I18N_EMAIL_LOCALES: 'de' };
  assert.deepEqual(['site', 'app', 'console', 'email'].map((s) => enabledLocales(s, env)[1]), ['tr', 'es', 'fr', 'de']);
  assert.deepEqual(enabledLocales('site', {}), ['en']);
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

test('the compact table agrees with the full tables, stays small, and its lookup can be inlined', () => {
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    assert.equal(lookupZoneLocale(ZONE_LOCALES, zone), localeForCountry(countryForTimeZone(zone)), zone);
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
