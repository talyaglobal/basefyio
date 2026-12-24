'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { CheckCircle2, ChevronRight, CircleAlert, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconTile, SectionHeader } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { billingPlansPath, useDashboard } from '@/lib/dashboard-context';
import { formatDateTime } from '@/lib/format';
import { elapsed } from '@/lib/i18n/elapsed';
import { attentionHref, limitNotices, type AttentionList, type PlanUsage } from '@/lib/usage-history';
import type { Section } from '@/lib/use-section';
import { SectionFailed } from './section-failed';

const SHOWN = 4;
const bold = (words: ReactNode) => <span className="font-medium text-foreground">{words}</span>;

/**
 * What a developer may have to act on: failures nobody fixed yet, errors of the last scans, limits at 80% or more, and
 * projects about to be deleted. One quiet line when there is none of it.
 */
export function AttentionCard({ section, plan, onRetry }: { section: Section<AttentionList>; plan: Section<PlanUsage>; onRetry: () => void }) {
  const t = useTranslations('home.attention');
  const tPlan = useTranslations('home.plan.metric');
  const format = useFormatter();
  const { teams } = useDashboard();
  const [all, setAll] = useState(false);

  const limits = limitNotices(plan.status === 'ready' ? plan.data : null).map((n) => ({
    key: `${n.teamId}:${n.metric}`,
    danger: n.percent >= 100,
    href: billingPlansPath(teams.find((x) => x.id === n.teamId)),
    text: t.rich(n.percent >= 100 ? 'atLimit' : 'nearLimit', {
      metric: tPlan(n.metric as 'api_requests'), name: n.name, percent: n.percent, b: bold,
    }),
    when: null as ReactNode,
  }));
  const list = section.status === 'ready' ? section.data : null;
  const problems = (list?.items ?? []).map((i) => ({
    key: `${i.kind}:${i.projectId}`,
    danger: i.kind === 'setup_failed' || i.kind === 'backup_failed',
    href: attentionHref(i.kind, i.projectId),
    text: t.rich(i.kind, { project: i.projectName, count: i.count ?? 0, b: bold }),
    when: (
      <time dateTime={i.at} title={formatDateTime(i.at)}>
        {i.kind === 'trash' ? format.relativeTime(new Date(i.at), new Date()) : elapsed(format, i.at, Date.now())}
      </time>
    ),
  }));
  const isLimitReached = (n: { danger: boolean }) => n.danger;
  const rows = [...limits.filter(isLimitReached), ...problems, ...limits.filter((n) => !isLimitReached(n))];

  if (section.status === 'loading' || (section.status === 'ready' && rows.length === 0 && plan.status === 'loading')) {
    return (
      <div role="status" aria-busy="true" className="flex h-12 items-center gap-2.5 rounded-md border bg-card px-5">
        <span className="sr-only">{t('loading')}</span>
        <Skeleton className="size-4" /><Skeleton className="h-3 w-56" />
      </div>
    );
  }
  if (section.status !== 'ready' && rows.length === 0) {
    return section.status === 'denied' ? null : (
      <section aria-label={t('title')} className="rounded-md border bg-card px-5 py-2.5"><SectionFailed text={t('failed')} onRetry={onRetry} /></section>
    );
  }
  if (rows.length === 0) {
    return (
      <section aria-label={t('title')} className="flex min-h-12 items-center gap-2.5 rounded-md border bg-card px-5 py-3 text-body-sm text-muted-foreground">
        <CheckCircle2 className="size-4 shrink-0" aria-hidden />
        {t('none')}
      </section>
    );
  }
  const hidden = (list?.total ?? 0) - (list?.items.length ?? 0);
  return (
    <section aria-labelledby="overview-attention" className="rounded-md border bg-card p-5">
      <SectionHeader className="mb-2" icon={TriangleAlert} tone="warning" title={<span id="overview-attention">{t('title')}</span>} />
      <ul className="-mx-2">
        {rows.slice(0, all ? undefined : SHOWN).map((r) => (
          <li key={r.key}>
            <Link href={r.href} prefetch={false} className="flex items-start gap-2.5 rounded-sm px-2 py-2 text-body-sm text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <IconTile icon={r.danger ? CircleAlert : TriangleAlert} tone={r.danger ? 'danger' : 'warning'} size="sm" className="mt-0.5" />
              <span className="min-w-0 flex-1 break-words">{r.text}</span>
              {r.when && <span className="shrink-0 text-caption font-normal leading-5">{r.when}</span>}
              <ChevronRight className="mt-0.5 size-4 shrink-0" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      {(rows.length > SHOWN || section.status === 'failed') && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {rows.length > SHOWN && (
            <Button variant="ghost" size="xs" className="-ml-2 text-muted-foreground" onClick={() => setAll((v) => !v)} aria-expanded={all}>
              {all ? t('fewer') : t('all', { count: rows.length })}
            </Button>
          )}
          {all && hidden > 0 && <span className="text-caption font-normal text-muted-foreground">{t('listed', { shown: list!.items.length, count: list!.total })}</span>}
          {section.status === 'failed' && <SectionFailed text={t('failed')} onRetry={onRetry} />}
        </div>
      )}
    </section>
  );
}
