'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import Link from 'next/link';
import { billingPlansPath, useDashboard, useViewTeam } from '@/lib/dashboard-context';
import { Button } from '@/components/ui/button';
import { OrganizationChooser } from '@/components/organization-chooser';
import { showsAllOrganizations } from '@/lib/billing-summary';
import { PageSkeleton } from '@/components/ui/skeleton';
import { UsageMeter } from '@/components/usage-meter';
import { uiLocale } from '@/lib/format';
import { enforcementKey, type EnforcedMetric, type EnforcementMode } from '@/lib/plan-resources';
import { FunctionsUsageCard } from '@/components/functions/functions-usage-card';

interface Usage {
  projectCount: number;
  storageBytes: string;
  memberCount: number;
  dbSizeBytes: string;
  apiRequestsMonth: number;
  bandwidthMonth: string;
  mauCount: number;
  lastCalculatedAt?: string;
}

interface PlanLimits {
  maxProjects: number | null;
  maxTeamMembers: number | null;
  maxStorageBytes: string | null;
  maxDbSizeBytes: string | null;
  maxApiRequests: number | null;
  maxBandwidthBytes: string | null;
  maxMau: number | null;
}

interface LimitMetric {
  metric: EnforcedMetric;
  limit: string | null;
  mode: EnforcementMode;
}

const bytesOrNull = (v: string | null) => (v ? parseInt(v, 10) : null);

export default function UsagePage() {
  const t = useTranslations('usage');
  const { activeTeamId, refreshKey, teams } = useDashboard();
  const { viewTeamId } = useViewTeam();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [plan, setPlan] = useState<PlanLimits | null>(null);
  const [limits, setLimits] = useState<{ exempt: boolean; metrics: LimitMetric[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const upgradeHref = billingPlansPath(teams.find((team) => team.id === activeTeamId));

  useEffect(() => {
    if (!activeTeamId) return;
    let cancelled = false;
    setLoading(true);
    Promise.allSettled([
      api.billing.usage(activeTeamId),
      api.billing.subscription(activeTeamId),
      api.billing.limits(activeTeamId),
    ]).then(([u, s, l]) => {
      if (cancelled) return;
      setUsage(u.status === 'fulfilled' ? (u.value as Usage) : null);
      setPlan(s.status === 'fulfilled' && s.value ? ((s.value as { plan: PlanLimits }).plan ?? null) : null);
      setLimits(l.status === 'fulfilled' ? (l.value as { exempt: boolean; metrics: LimitMetric[] }) : null);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [activeTeamId, refreshKey]);

  // All organizations: ask which one first, like Billing.
  if (showsAllOrganizations(viewTeamId, teams.length)) return <OrganizationChooser section="usage" />;
  if (loading) return <PageSkeleton />;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={upgradeHref}>{t('upgrade')}</Link>
          </Button>
        }
      />
      {usage && plan ? (
        <div data-tour="usage-meters" className="rounded-md border bg-card p-6">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.projects')} current={usage.projectCount} max={plan.maxProjects} />
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.members')} current={usage.memberCount} max={plan.maxTeamMembers} />
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.storage')} current={parseInt(usage.storageBytes || '0', 10)} max={bytesOrNull(plan.maxStorageBytes)} format="bytes" />
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.database')} current={parseInt(usage.dbSizeBytes || '0', 10)} max={bytesOrNull(plan.maxDbSizeBytes)} format="bytes" />
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.apiRequests')} current={usage.apiRequestsMonth} max={plan.maxApiRequests} />
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.bandwidth')} current={parseInt(usage.bandwidthMonth || '0', 10)} max={bytesOrNull(plan.maxBandwidthBytes)} format="bytes" />
            <UsageMeter upgradeHref={upgradeHref} label={t('metric.activeUsers')} current={usage.mauCount ?? 0} max={plan.maxMau} />
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            {t('measuring')}
            {usage.lastCalculatedAt && !Number.isNaN(Date.parse(usage.lastCalculatedAt)) && (
              <>
                {' '}
                {t.rich('lastMeasured', {
                  date: new Date(usage.lastCalculatedAt).toLocaleString(uiLocale()),
                  time: (words) => <time dateTime={usage.lastCalculatedAt}>{words}</time>,
                })}
              </>
            )}
          </p>
          {limits && !limits.exempt && (
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {limits.metrics
                .filter((m) => m.limit !== null)
                .map((m) => (
                  <li key={m.metric}>{t(enforcementKey(m.metric, m.mode))}</li>
                ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('notAvailable')}</p>
      )}
      {activeTeamId && <FunctionsUsageCard teamId={activeTeamId} />}
    </div>
  );
}
