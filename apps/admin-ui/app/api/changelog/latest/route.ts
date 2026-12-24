import { NextResponse } from 'next/server';
import { listChangelogEntries, getLatestVersion } from '@/lib/changelog';

// Entries are committed to git and fixed per build. Next's default for a revalidated route is
// "s-maxage=60, stale-while-revalidate=<a year>", which let shared caches keep answering with
// the previous release's entry after a deploy. Always ask the pod that serves this build.
export const dynamic = 'force-dynamic';
const HEADERS = { 'Cache-Control': 'private, no-cache, must-revalidate' };

/**
 * Returns just the metadata the "What's new" header dot needs: latest
 * entry's slug + date. Keeps payload tiny. `?lang=` as in the list.
 */
export async function GET(req: Request) {
  const entries = listChangelogEntries(new URL(req.url).searchParams.get('lang') ?? 'en');
  if (entries.length === 0) {
    return NextResponse.json({ latest: null }, { headers: HEADERS });
  }
  const top = entries[0];
  return NextResponse.json({
    latest: {
      slug: top.slug,
      date: top.date,
      title: top.title,
      version: top.version,
      kind: top.kind,
      summary: top.summary,
      ...(top.lang ? { lang: top.lang } : {}),
    },
    version: getLatestVersion(),
  }, { headers: HEADERS });
}
