import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { getChangelogEntry, listChangelogEntries, renderMarkdown, KIND_BADGE_CLASS } from '@/lib/changelog';
import { entryLanguage } from '@/lib/changelog-language';
import { ArrowLeft, ArrowRight } from 'lucide-react';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const entry = getChangelogEntry(slug, await getLocale());
  if (!entry) return {};
  return { title: entry.title, description: entry.summary };
}

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const entry = getChangelogEntry(slug, await getLocale());
  if (!entry) notFound();
  const t = await getTranslations('changelog.article');
  const tKind = await getTranslations('changelog.kind');
  const format = await getFormatter();
  const locale = await getLocale();
  const words = entryLanguage(entry, locale);
  const all = listChangelogEntries(locale);
  const idx = all.findIndex((e) => e.slug === slug);
  const newer = idx > 0 ? all[idx - 1] : null;
  const older = idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null;

  return (
    <div className="mx-auto w-full max-w-2xl py-8 sm:py-12">
      {/* Back link */}
      <Link
        href="/dashboard/changelog"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        {t('allUpdates')}
      </Link>

      {words.lang ? <p className="mt-6 border-l-2 border-border pl-3 text-sm text-muted-foreground">{t('englishOnly')}</p> : null}

      {/* Header */}
      <header className="mt-6 border-b border-border pb-8">
        <div className="flex items-center gap-3">
          <span className={'inline-block rounded-xs px-3 py-1 text-xs font-medium ' + KIND_BADGE_CLASS[entry.kind]}>
            {tKind(entry.kind)}
          </span>
          <time className="text-sm text-muted-foreground" dateTime={entry.date}>
            {format.dateTime(new Date(`${entry.date}T00:00:00Z`), { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}
          </time>
        </div>
        <h1 className="mt-4 text-3xl font-semibold leading-tight tracking-tight sm:text-4xl" {...words}>
          {entry.title}
        </h1>
        {entry.summary && (
          <p className="mt-3 text-lg leading-relaxed text-muted-foreground" {...words}>
            {entry.summary}
          </p>
        )}
      </header>

      {/* Article body */}
      <article
        className="changelog-prose mt-8"
        {...words}
        dangerouslySetInnerHTML={{ __html: renderMarkdown(entry.body) }}
      />

      {(newer || older) && (
        <nav aria-label={t('nav')} className="mt-12 flex items-start justify-between gap-4 border-t border-border pt-6 text-sm">
          {older ? (
            <Link href={`/dashboard/changelog/${older.slug}`} className="group flex max-w-[48%] flex-col gap-1 text-muted-foreground hover:text-foreground">
              <span className="inline-flex items-center gap-1.5"><ArrowLeft className="h-3.5 w-3.5" />{t('older')}</span>
              <span className="font-medium text-foreground" {...entryLanguage(older, locale)}>{older.title}</span>
            </Link>
          ) : <span />}
          {newer ? (
            <Link href={`/dashboard/changelog/${newer.slug}`} className="group flex max-w-[48%] flex-col items-end gap-1 text-right text-muted-foreground hover:text-foreground">
              <span className="inline-flex items-center gap-1.5">{t('newer')}<ArrowRight className="h-3.5 w-3.5" /></span>
              <span className="font-medium text-foreground" {...entryLanguage(newer, locale)}>{newer.title}</span>
            </Link>
          ) : <span />}
        </nav>
      )}
    </div>
  );
}
