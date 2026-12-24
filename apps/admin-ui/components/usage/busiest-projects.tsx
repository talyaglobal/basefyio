'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Trophy } from 'lucide-react';
import { SectionHeader } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { formatUsage, formatUsageShort, isSize, sparkline, type UsageHistory, type UsageMetric } from '@/lib/usage-history';
import type { Section } from '@/lib/use-section';
import { cn } from '@/lib/utils';

const SPARK = { width: 96, height: 24 };

/** The projects with the most of the figure the usage chart shows, over the same time. */
export function BusiestProjects({ section, metric }: { section: Section<UsageHistory>; metric: UsageMetric }) {
  const t = useTranslations('home.busiest');
  const tUsage = useTranslations('usageChart');
  // The usage chart beside it says that the figures did not load, and offers to try again.
  if (section.status === 'failed' || section.status === 'denied') return null;
  const data = section.status === 'ready' ? section.data : null;
  const projects = data?.metrics[metric].projects.filter((p) => p.total > 0) ?? [];

  return (
    <section className={cn('min-w-0 rounded-md border bg-card p-5 transition-opacity', section.status === 'ready' && section.refreshing && 'opacity-60')} aria-labelledby="overview-busiest">
      <SectionHeader
        className="mb-3"
        icon={Trophy}
        title={<span id="overview-busiest">{t(isSize(metric) ? 'largest' : 'title')}</span>}
        description={data ? `${tUsage(`metric.${metric}`)} · ${tUsage(`range.${data.range}`)}` : '\u00a0'}
      />
      {!data ? (
        <div role="status" aria-busy="true" className="space-y-1">
          <span className="sr-only">{tUsage('loading')}</span>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex h-10 items-center gap-4"><Skeleton className="h-3 w-40" /><Skeleton className="ml-auto h-3 w-16" /></div>
          ))}
        </div>
      ) : projects.length === 0 ? (
        <p className="py-2 text-body-sm text-muted-foreground">{tUsage('none')}</p>
      ) : (
        <ol className="-mx-2">
          {projects.map((p) => (
            <li key={p.id}>
              <Link
                href={`/dashboard/projects/${p.id}`}
                prefetch={false}
                className="flex h-10 items-center gap-3 rounded-sm px-2 text-body-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                <svg aria-hidden viewBox={`0 0 ${SPARK.width} ${SPARK.height}`} preserveAspectRatio="none" className="h-6 w-14 shrink-0 text-brand-text wide:w-24">
                  {sparkline(p.values, SPARK.width, SPARK.height).map((d) => (
                    <path key={d} d={d} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                  ))}
                </svg>
                <span className="w-16 shrink-0 text-right tabular-nums wide:w-20" title={formatUsage(metric, p.total)}>{formatUsageShort(metric, p.total)}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
