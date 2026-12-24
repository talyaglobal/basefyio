import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALE_CODES } from '@basefyio/i18n';
import { NextRequest } from 'next/server';
import { resolveLocale, zoneHintLocales } from '@/lib/i18n/request-locale';
import { SURFACE_HEADER, uiSurface } from '@/lib/i18n/surface';
import { loadMessages } from '@/lib/i18n/messages';
import { overEnglish } from '@/lib/i18n/over-english';
import { messageFallback } from '@/lib/i18n/config';
import { documentLocale } from '@/lib/i18n/document-locale';
import { middleware } from '@/middleware';

const PROD = { NODE_ENV: 'production', I18N_AUTH_LOCALES: 'en,tr,ja', I18N_APP_LOCALES: 'en,tr,de,ar', I18N_CONSOLE_LOCALES: 'en,fr' };
const ENGLISH = { locale: 'en', source: 'default', enabled: ['en'] };
const resolve = (headers: Record<string, string>, env: Record<string, string | undefined> = PROD) =>
  resolveLocale((name) => headers[name] ?? null, env);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('uiSurface', () => {
  it.each([
    ['admin.basefyio.com', '/console', 'console'],
    ['admin.basefyio.com', '/login', 'auth'],
    ['admin.basefyio.com', '/', 'console'],
    ['app.basefyio.com', '/dashboard', 'app'],
    ['app.basefyio.com', '/console', 'app'],
    ['app.basefyio.com', '/signup', 'auth'],
    ['localhost:3000', '/login', 'auth'],
    ['localhost:3000', '/login/x', 'app'],
    ['localhost:3000', '/', 'app'],
    ['localhost:3000', '/dashboard/projects', 'app'],
    ['localhost:3000', '/consoles', 'app'],
    ['localhost:3000', '/console', 'console'],
    ['localhost:3000', '/console/seo', 'console'],
    ['localhost:3000', '/dashboard/admin/seo', 'console'],
  ])('%s%s is the %s', (host, path, surface) => {
    expect(uiSurface(host, path)).toBe(surface);
  });

  it('reaches the renderer through the middleware, whatever the browser sent', () => {
    const run = (url: string, headers: Record<string, string> = {}) =>
      middleware(new NextRequest(url, { headers: { host: new URL(url).host, ...headers } })).headers.get(
        `x-middleware-request-${SURFACE_HEADER}`,
      );
    expect(run('https://app.basefyio.com/login', { [SURFACE_HEADER]: 'console' })).toBe('auth');
    expect(run('https://app.basefyio.com/dashboard', { [SURFACE_HEADER]: 'auth' })).toBe('app');
    expect(run('https://admin.basefyio.com/console')).toBe('console');
    expect(run('http://localhost:3000/console')).toBe('console');
    expect(run('http://10.0.0.5:3000/seo', { 'x-forwarded-host': 'admin.example.com' })).toBe('console');
  });
});

describe('resolveLocale', () => {
  it('is English with nothing configured, whatever the browser asks for', () => {
    expect(resolve({ 'accept-language': 'tr', cookie: 'bf_locale=de; bf_tz_locale=tr' }, { NODE_ENV: 'production' })).toEqual({
      locale: 'en',
      source: 'default',
      surface: 'app',
      enabled: ['en'],
      surfaces: { auth: ENGLISH, app: ENGLISH, console: ENGLISH },
    });
  });

  it('gives the sign-in pages their own list, and the dashboard nothing from it', () => {
    const auth = { [SURFACE_HEADER]: 'auth' };
    const onlyAuth = { NODE_ENV: 'production', I18N_AUTH_LOCALES: 'en,tr' };
    const cookie = 'bf_locale=tr';
    expect(resolve({ ...auth, cookie }, onlyAuth)).toMatchObject({ locale: 'tr', surface: 'auth', enabled: ['en', 'tr'] });
    expect(resolve({ cookie }, onlyAuth)).toMatchObject({ locale: 'en', surface: 'app', enabled: ['en'] });
    expect(resolve({ [SURFACE_HEADER]: 'console', cookie }, onlyAuth)).toMatchObject({ locale: 'en', surface: 'console', enabled: ['en'] });
    expect(resolve({ ...auth, cookie }, { NODE_ENV: 'production', I18N_APP_LOCALES: 'en,tr' })).toMatchObject({ locale: 'en', enabled: ['en'] });
  });

  it("takes the website's language after the choice and before Accept-Language", () => {
    const auth = { [SURFACE_HEADER]: 'auth', 'accept-language': 'en-US,en;q=0.9' };
    expect(resolve({ ...auth, cookie: 'bf_site_locale=tr; bf_tz_locale=ja' })).toMatchObject({ locale: 'tr', source: 'site' });
    expect(resolve({ ...auth, cookie: 'bf_site_locale=tr; bf_locale=en' })).toMatchObject({ locale: 'en', source: 'cookie' });
    expect(resolve({ ...auth, cookie: 'bf_site_locale=de' })).toMatchObject({ locale: 'en', source: 'accept-language' });
    expect(resolve({ ...auth, cookie: 'bf_site_locale=en', 'accept-language': 'tr' })).toMatchObject({ locale: 'en', source: 'site' });
    // On the dashboard the same cookie counts by the dashboard's own list.
    expect(resolve({ cookie: 'bf_site_locale=ja', 'accept-language': 'en' })).toMatchObject({ locale: 'en', surface: 'app' });
  });

  it('takes the cookie, then Accept-Language, then the time zone hint', () => {
    const all = { cookie: 'bf_locale=de; bf_tz_locale=ar', 'accept-language': 'tr' };
    expect(resolve(all)).toMatchObject({ locale: 'de', source: 'cookie' });
    expect(resolve({ ...all, cookie: 'bf_tz_locale=ar' })).toMatchObject({ locale: 'tr', source: 'accept-language' });
    expect(resolve({ cookie: 'bf_tz_locale=ar', 'accept-language': 'ku' })).toMatchObject({ locale: 'ar', source: 'time-zone' });
    expect(resolve({ cookie: 'bf_tz_locale=-' })).toMatchObject({ locale: 'en', source: 'default' });
  });

  it('gives the console its own list', () => {
    const console_ = { [SURFACE_HEADER]: 'console' };
    expect(resolve({ ...console_, 'accept-language': 'tr' })).toMatchObject({ locale: 'en', surface: 'console', enabled: ['en', 'fr'] });
    expect(resolve({ ...console_, 'accept-language': 'fr' })).toMatchObject({ locale: 'fr' });
    expect(resolve({ 'accept-language': 'fr' })).toMatchObject({ locale: 'en', surface: 'app' });
  });

  it('offers the pseudo-locale outside production only', () => {
    const env = { I18N_APP_LOCALES: 'en,en-XA' };
    const headers = { cookie: 'bf_locale=en-XA' };
    expect(resolve(headers, { ...env, NODE_ENV: 'development' }).locale).toBe('en-XA');
    expect(resolve(headers, { ...env, NODE_ENV: 'production' })).toMatchObject({ locale: 'en', enabled: ['en'] });
  });

  it('looks up the time zone for every surface at once', () => {
    expect(zoneHintLocales({ I18N_SITE_LOCALES: 'tr', I18N_EMAIL_LOCALES: 'de,tr' }).sort()).toEqual(['de', 'en', 'tr']);
    expect(zoneHintLocales({})).toEqual(['en']);
  });
});

describe('messages', () => {
  it('shows English for whatever a translation lacks', () => {
    const english = { a: 'A', b: { c: 'C', d: 'D' }, e: { f: 'F' } };
    expect(overEnglish(english, { a: '', b: { c: 'x', extra: 'no' }, e: 'not an object' })).toEqual({
      a: 'A',
      b: { c: 'x', d: 'D' },
      e: { f: 'F' },
    });
    expect(overEnglish(english, undefined)).toEqual(english);
  });

  it('loads a language without catalogs as English', async () => {
    // A language of the registry that has no folder yet. Once every language has one, nothing is left to check here.
    const without = LOCALE_CODES.find((code) => !existsSync(fileURLToPath(new URL(`../../messages/${code}`, import.meta.url))));
    if (!without) return;
    expect(await loadMessages(without)).toEqual(await loadMessages('en'));
  });

  it('never shows a raw key in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(messageFallback({ namespace: 'common', key: 'nope' })).toBe('');
  });
});

describe('documentLocale', () => {
  const page = (lang: string, cookie = '') => vi.stubGlobal('document', { documentElement: { lang }, cookie });
  it('reads <html>, then the choice, then falls back to English', () => {
    expect(documentLocale()).toEqual({ lang: 'en', dir: 'ltr' });
    page('ar', 'bf_locale=de');
    expect(documentLocale()).toEqual({ lang: 'ar', dir: 'rtl' });
    page('', 'x=1; bf_locale=de');
    expect(documentLocale()).toEqual({ lang: 'de', dir: 'ltr' });
    page('');
    expect(documentLocale()).toEqual({ lang: 'en', dir: 'ltr' });
  });
});
