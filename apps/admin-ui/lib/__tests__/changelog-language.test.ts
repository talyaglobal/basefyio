import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GET as listRoute } from '@/app/api/changelog/route';
import { GET as latestRoute } from '@/app/api/changelog/latest/route';
import { GET as entryRoute } from '@/app/api/changelog/[slug]/route';
import { getChangelogEntry, listChangelogEntries } from '@/lib/changelog';
import { changelogUrl, entryLanguage } from '@/lib/changelog-language';

const translations = path.join(process.cwd(), 'content/changelog-i18n/tr');
const files = fs.readdirSync(translations).filter((f) => f.endsWith('.md'));
const get = async (route: (req: Request) => Promise<Response>, query = '') => (await route(new Request(`http://localhost/api/changelog${query}`))).json();
const SLUG = 'release-5-23-0';

describe('changelog in another language', () => {
  const english = listChangelogEntries();
  const turkish = listChangelogEntries('tr');

  it('has the same entries in the same order, each saying the language of its words', () => {
    expect(turkish.map((e) => [e.slug, e.date, e.kind, e.version])).toEqual(english.map((e) => [e.slug, e.date, e.kind, e.version]));
    expect(turkish.filter((e) => e.lang === 'tr')).toHaveLength(files.length);
    expect(turkish.filter((e) => e.lang === 'en')).toHaveLength(english.length - files.length);
    expect(english.every((e) => e.lang === undefined)).toBe(true);
  });

  it('shows a translated entry with its words and an older one in English', () => {
    const entry = getChangelogEntry(SLUG, 'tr');
    expect(entry).toMatchObject({ lang: 'tr', slug: SLUG, date: '2026-12-23', version: 'v05.23.00' });
    expect(entry?.title).not.toBe(getChangelogEntry(SLUG)?.title);
    expect(entry?.body).toContain('## Yeni');
    const old = english.find((e) => e.date < '2026-12-23')!;
    expect(getChangelogEntry(old.slug, 'tr')).toEqual({ ...old, lang: 'en' });
  });

  it('answers an unknown language in English and never reads outside its folder', () => {
    for (const lang of ['xx', '../changelog', '__proto__', '']) expect(listChangelogEntries(lang)).toEqual(english);
  });

  it('serves the lists the site and the header ask for', async () => {
    const plain = await get(listRoute);
    expect(plain).toHaveLength(english.length);
    expect(plain[0]).not.toHaveProperty('lang');
    expect(plain[0]).not.toHaveProperty('body');
    const only = await get(listRoute, '?lang=tr&only=translated');
    expect(only).toHaveLength(files.length);
    expect(only.every((e: { lang: string }) => e.lang === 'tr')).toBe(true);
    expect((await get(latestRoute, '?lang=tr')).latest.slug).toBe(english[0].slug);
    expect((await get(latestRoute)).latest).not.toHaveProperty('lang');
    const one = await entryRoute(new Request(`http://localhost/api/changelog/${SLUG}?lang=tr`), { params: Promise.resolve({ slug: SLUG }) });
    expect(await one.json()).toMatchObject({ lang: 'tr', slug: SLUG });
  });

  it('marks English words on a page in another language, also those of a server that knows no languages', () => {
    expect(changelogUrl('en', '/latest')).toBe('/api/changelog/latest');
    expect(changelogUrl('tr')).toBe('/api/changelog?lang=tr');
    expect(entryLanguage({ lang: 'tr' }, 'tr')).toEqual({});
    expect(entryLanguage({ lang: 'en' }, 'tr')).toEqual({ lang: 'en', dir: 'ltr' });
    expect(entryLanguage({}, 'tr')).toEqual({ lang: 'en', dir: 'ltr' });
    expect(entryLanguage({}, 'en')).toEqual({});
  });
});
