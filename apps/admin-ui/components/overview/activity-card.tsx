'use client';

import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { History } from 'lucide-react';
import { SectionHeader } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/format';
import { elapsed } from '@/lib/i18n/elapsed';
import { useActivityText } from '@/lib/i18n/use-activity-text';
import type { OverviewActivityItem } from '@/lib/types';
import type { Section } from '@/lib/use-section';
import { SectionFailed } from './section-failed';

/** The newest changes across the projects; each opens the activity log it is from. */
export function ActivityCard({ section, onRetry }: { section: Section<{ items: OverviewActivityItem[] }>; onRetry: () => void }) {
  const t = useTranslations('home.activity');
  const format = useFormatter();
  const say = useActivityText();
  if (section.status === 'denied') return null;
  return (
    <section className="min-w-0 rounded-md border bg-card p-5" aria-labelledby="overview-activity">
      <SectionHeader className="mb-3" icon={History} title={<span id="overview-activity">{t('title')}</span>} description={t('description')} />
      {section.status === 'failed' ? (
        <SectionFailed text={t('failed')} onRetry={onRetry} />
      ) : section.status === 'loading' ? (
        <div role="status" aria-busy="true">
          <span className="sr-only">{t('loading')}</span>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="flex h-[52px] flex-col justify-center gap-2"><Skeleton className="h-3 w-4/5" /><Skeleton className="h-3 w-2/5" /></div>
          ))}
        </div>
      ) : section.data.items.length === 0 ? (
        <p className="py-2 text-body-sm text-muted-foreground">{t('none')}</p>
      ) : (
        <ul className="-mx-2">
          {section.data.items.map((item) => {
            const { title } = say({ ...item, detail: null });
            return (
              <li key={item.id}>
                <Link
                  href={`/dashboard/projects/${item.projectId}/logs`}
                  prefetch={false}
                  className="block rounded-sm px-2 py-1.5 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="block truncate text-body-sm" title={title}>{title}</span>
                  <span className="flex gap-1.5 text-caption font-normal text-muted-foreground">
                    <span className="min-w-0 truncate">{[item.projectName, item.actorName].filter(Boolean).join(' · ')}</span>
                    <time className="ml-auto shrink-0" dateTime={item.createdAt} title={formatDateTime(item.createdAt)}>{elapsed(format, item.createdAt, Date.now())}</time>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
