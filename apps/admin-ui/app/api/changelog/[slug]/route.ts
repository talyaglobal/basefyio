import { NextResponse } from 'next/server';
import { getChangelogEntry } from '@/lib/changelog';

export const revalidate = 60;

/** One changelog entry with its Markdown body, for the marketing site's release pages. Public, like the list. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const entry = /^[a-z0-9-]{1,80}$/.test(slug) ? getChangelogEntry(slug) : null;
  if (!entry) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(entry);
}
