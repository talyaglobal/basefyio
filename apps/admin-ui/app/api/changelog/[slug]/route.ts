import { NextResponse } from 'next/server';
import { CHANGELOG_CACHE, getChangelogEntry } from '@/lib/changelog';

/** One changelog entry with its Markdown body, for the marketing site's release pages. Public; `?lang=` as in the list. */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const entry = /^[a-z0-9-]{1,80}$/.test(slug) ? getChangelogEntry(slug, new URL(req.url).searchParams.get('lang') ?? 'en') : null;
  if (!entry) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(entry, { headers: CHANGELOG_CACHE });
}
