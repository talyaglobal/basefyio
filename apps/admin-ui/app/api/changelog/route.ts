import { NextResponse } from 'next/server';
import { CHANGELOG_CACHE, listChangelogEntries } from '@/lib/changelog';

/**
 * All changelog entries (without the body) for the list pages and the marketing site. `?lang=tr` gives them in that
 * language, each with `lang`: the language its words are in, `en` where there is no translation. `&only=translated`
 * leaves the English ones out; the site lays the rest over the English list it already has.
 */
export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const locale = query.get('lang') ?? 'en';
  const all = listChangelogEntries(locale).map(({ body: _, ...rest }) => rest);
  return NextResponse.json(query.get('only') === 'translated' ? all.filter((e) => e.lang === locale) : all, { headers: CHANGELOG_CACHE });
}
