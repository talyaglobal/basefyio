'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import type { ChangelogEntry } from '@/lib/changelog';
import { changelogUrl, entryLanguage } from '@/lib/changelog-language';
import { PageHeader } from '@/components/ui/page-header';

const PAGE_SIZE = 5;

/** Soft SVG background — database / data-flow motif */
function TimelineBackground() {
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.03] dark:opacity-[0.04]"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <defs>
        <pattern id="tl-grid" width="60" height="60" patternUnits="userSpaceOnUse">
          <circle cx="30" cy="30" r="1.5" fill="currentColor" />
        </pattern>
        <pattern id="tl-db" width="240" height="200" patternUnits="userSpaceOnUse">
          <rect width="240" height="200" fill="url(#tl-grid)" />
          <ellipse cx="120" cy="60" rx="36" ry="10" stroke="currentColor" strokeWidth="1.5" fill="none" />
          <path d="M84 60v50c0 5.5 16 10 36 10s36-4.5 36-10V60" stroke="currentColor" strokeWidth="1.5" fill="none" />
          <ellipse cx="120" cy="110" rx="36" ry="10" stroke="currentColor" strokeWidth="1.5" fill="none" opacity="0.5" />
          <line x1="120" y1="120" x2="120" y2="150" stroke="currentColor" strokeWidth="1" strokeDasharray="4 4" />
          <circle cx="120" cy="155" r="4" stroke="currentColor" strokeWidth="1" fill="none" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#tl-db)" />
    </svg>
  );
}

export default function DashboardChangelogPage() {
  const [entries, setEntries] = useState<ChangelogEntry[]>([]);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const loaderRef = useRef<HTMLDivElement>(null);
  const t = useTranslations('changelog.list');
  const tKind = useTranslations('changelog.kind');
  const format = useFormatter();
  const locale = useLocale();
  // An entry carries a calendar date: read and written as UTC, so no time zone moves it.
  const written = (date: string, month: 'short' | 'long', day?: 'numeric') =>
    format.dateTime(new Date(`${date}T00:00:00Z`), { year: 'numeric', month, day, timeZone: 'UTC' });

  useEffect(() => {
    fetch(changelogUrl(locale))
      .then((r) => r.json())
      .then((data) => {
        setEntries(data);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [locale]);

  const loadMore = useCallback(() => {
    setVisible((v) => Math.min(v + PAGE_SIZE, entries.length));
  }, [entries.length]);

  useEffect(() => {
    const el = loaderRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) loadMore();
      },
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore]);

  const shown = entries.slice(0, visible);
  const hasMore = visible < entries.length;

  // Group by month
  const groups: { key: string; label: string; items: ChangelogEntry[] }[] = [];
  for (const entry of shown) {
    const label = written(entry.date, 'long');
    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.items.push(entry);
    } else {
      groups.push({ key: entry.date.slice(0, 7), label, items: [entry] });
    }
  }

  const kindBadge: Record<ChangelogEntry['kind'], { cls: string; dot: string }> = {
    feature: {
      cls: 'border border-info-border bg-info-subtle text-info-text',
      dot: 'bg-primary',
    },
    bugfix: {
      cls: 'border border-warning-border bg-warning-subtle text-warning-text',
      dot: 'bg-warning',
    },
    improvement: {
      cls: 'border border-neutral-border bg-neutral-subtle text-neutral-text',
      dot: 'bg-primary',
    },
    breaking: {
      cls: 'border border-danger-border bg-danger-subtle text-danger-text',
      dot: 'bg-danger',
    },
  };

  return (
    <div className="relative mx-auto w-full max-w-4xl">
      <TimelineBackground />

      <div className="relative">
        <PageHeader className="mb-10" title={t('title')} description={t('description')} />

        {loading ? (
          <div className="flex justify-center py-20">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : entries.length === 0 ? (
          <p className="text-muted-foreground">{t('empty')}</p>
        ) : (
          <div className="space-y-12">
            {groups.map((group) => (
              <div key={group.key}>
                {/* Month header */}
                <div className="mb-6 flex items-center gap-4">
                  <span className="rounded-xs border bg-muted px-3 py-1 text-sm font-medium text-foreground">
                    {group.label}
                  </span>
                  <div className="h-px flex-1 bg-border" />
                </div>

                {/* Timeline — alternating left/right on desktop */}
                <div className="relative">
                  {/* Center line */}
                  <div className="absolute left-5 top-0 bottom-0 w-px bg-border md:left-1/2 md:-translate-x-px" />

                  <div className="space-y-8 md:space-y-10">
                    {group.items.map((e, idx) => {
                      const badge = kindBadge[e.kind] || kindBadge.improvement;
                      const dateStr = written(e.date, 'short', 'numeric');
                      const isLeft = idx % 2 === 0;

                      return (
                        <div key={e.slug} className="relative flex items-start md:justify-between">
                          {/* Timeline dot */}
                          <div
                            className={
                              'absolute left-5 top-6 z-10 h-4 w-4 -translate-x-1/2 rounded-full ring-4 ring-background md:left-1/2 ' +
                              badge.dot
                            }
                          >
                            <div className="absolute inset-0.5 rounded-full bg-background" />
                            <div className={'absolute inset-1 rounded-full ' + badge.dot} />
                          </div>

                          {/* Date badge — opposite side, snug to the dot */}
                          <div
                            className={
                              'hidden md:flex md:w-[calc(50%-2rem)] items-start pt-5 ' +
                              (isLeft ? 'order-2 justify-start pl-3' : 'order-1 justify-end pr-3')
                            }
                          >
                            <span className="rounded-xs border bg-background px-3 py-1 text-xs font-medium text-muted-foreground whitespace-nowrap">
                              {dateStr}
                            </span>
                          </div>

                          {/* Card */}
                          <div
                            className={
                              'ml-10 flex-1 md:ml-0 md:w-[calc(50%-2rem)] ' +
                              (isLeft ? 'md:order-1 md:pr-10' : 'md:order-2 md:pl-10')
                            }
                          >
                            <Link
                              href={'/dashboard/changelog/' + e.slug}
                              className="group block overflow-hidden rounded-md border bg-card transition-colors duration-200 hover:border-primary/30"
                            >
                              {/* Gradient top bar */}
                              <div className={'h-1 w-full ' + badge.cls.replace('text-white', '')} />

                              <div className="p-5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className={'inline-block rounded-xs px-2.5 py-0.5 text-xs font-semibold ' + badge.cls}>
                                    {tKind(kindBadge[e.kind] ? e.kind : 'improvement')}
                                  </span>
                                  {e.version && (
                                    <span className="inline-block rounded-xs border px-2 py-0.5 text-xs font-mono text-muted-foreground">
                                      {e.version}
                                    </span>
                                  )}
                                  <span className="text-xs text-muted-foreground md:hidden">{dateStr}</span>
                                </div>
                                <h2 className="mt-3 text-base font-semibold leading-snug group-hover:text-primary transition-colors" {...entryLanguage(e, locale)}>
                                  {e.title}
                                </h2>
                                <p className="mt-2 text-sm leading-relaxed text-muted-foreground line-clamp-2" {...entryLanguage(e, locale)}>
                                  {e.summary}
                                </p>
                                <span className="mt-3 inline-flex items-center text-xs font-medium text-primary opacity-0 transition-opacity group-hover:opacity-100">
                                  {t('readMore')}
                                </span>
                              </div>
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ))}

            {/* Lazy load trigger */}
            {hasMore && (
              <div ref={loaderRef} className="flex justify-center py-8">
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            )}

            {/* Timeline end dot */}
            {!hasMore && entries.length > 0 && (
              <div className="flex justify-center">
                <div className="h-3 w-3 rounded-full bg-primary/20" />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
