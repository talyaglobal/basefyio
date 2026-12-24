'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Gauge } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SectionHeader } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { UsageMeter } from '@/components/usage-meter';
import { billingPlansPath, orgPath, useDashboard, useOrgNoun } from '@/lib/dashboard-context';
import { formatDateInputValue } from '@/lib/format';
import { byClosestLimit, closestLimit, monthItems, type PlanUsage, type PlanUsageItem } from '@/lib/usage-history';
import type { Section } from '@/lib/use-section';
import { SectionFailed } from './section-failed';

const ORGANIZATIONS = 4;

/** This month against the plan: every limit of one organization, or the closest limit of each of several. */
export function PlanUsageCard({ section, onRetry }: { section: Section<PlanUsage>; onRetry: () => void }) {
  const t = useTranslations('home.plan');
  const { org } = useOrgNoun();
  const { teams } = useDashboard();
  const [all, setAll] = useState(false);
  const data = section.status === 'ready' ? section.data : null;
  const organizations = byClosestLimit(data?.organizations ?? []);
  const only = organizations.length === 1 ? organizations[0] : null;
  const team = (id: string) => teams.find((x) => x.id === id);

  const meter = (item: PlanUsageItem, teamId: string) => (
    <UsageMeter
      key={item.metric}
      label={t(`metric.${item.metric as 'api_requests' | 'bandwidth' | 'database' | 'storage' | 'mau'}`)}
      current={item.used}
      max={item.limit}
      format={item.unit === 'bytes' ? 'bytes' : 'number'}
      upgradeHref={billingPlansPath(team(teamId))}
    />
  );

  return (
    <section className="min-w-0 rounded-md border bg-card p-5" aria-labelledby="overview-plan">
      <SectionHeader
        className="mb-4"
        icon={Gauge}
        title={<span id="overview-plan">{t('title')}</span>}
        description={!data ? '\u00a0' : only ? (only.planName ? t('ofPlan', { plan: only.planName }) : undefined) : t('ofPlans', { org })}
      />
      {section.status === 'failed' ? (
        <SectionFailed text={t('failed')} onRetry={onRetry} />
      ) : !data ? (
        <div role="status" aria-busy="true" className="space-y-4">
          <span className="sr-only">{t('loading')}</span>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="space-y-2"><div className="flex h-5 items-center justify-between"><Skeleton className="h-3 w-24" /><Skeleton className="h-3 w-20" /></div><Skeleton className="h-2" /></div>
          ))}
          <div className="h-9"><Skeleton className="h-3 w-52" /></div>
        </div>
      ) : (
        <>
          {only ? (
            <div className="space-y-4">{monthItems(only).map((i) => meter(i, only.teamId))}</div>
          ) : (
            <ul className="space-y-4">
              {organizations.slice(0, all ? undefined : ORGANIZATIONS).map((o) => {
                const closest = closestLimit(o);
                return (
                  <li key={o.teamId} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <Link href={orgPath(team(o.teamId) ?? { id: o.teamId }, '/billing')} prefetch={false} className="min-w-0 truncate text-body-sm font-medium underline-offset-2 hover:underline">
                        {o.name}
                      </Link>
                      {o.planName && <span className="shrink-0 text-caption font-normal text-muted-foreground">{o.planName}</span>}
                    </div>
                    {closest ? meter(closest, o.teamId) : <p className="text-body-sm text-muted-foreground">{t('noLimit')}</p>}
                  </li>
                );
              })}
            </ul>
          )}
          {organizations.length > ORGANIZATIONS && (
            <Button variant="ghost" size="xs" className="-ml-2 mt-3 text-muted-foreground" onClick={() => setAll((v) => !v)}>
              {all ? t('fewer') : t('all', { count: organizations.length })}
            </Button>
          )}
          <p className="mt-4 text-caption font-normal text-muted-foreground">
            {t('resets', { date: formatDateInputValue(data.resetsAt.slice(0, 10)) })}
          </p>
          {only && (
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-caption">
              <Link href="/dashboard/usage" prefetch={false} className="text-link underline-offset-2 hover:underline">{t('usage')}</Link>
              <Link href={team(only.teamId) ? orgPath(team(only.teamId), '/billing') : '/dashboard/billing'} prefetch={false} className="text-link underline-offset-2 hover:underline">{t('billing')}</Link>
            </p>
          )}
        </>
      )}
    </section>
  );
}
