'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import Link from 'next/link';
import { billingPlansPath, useDashboard, useViewTeam } from '@/lib/dashboard-context';
import { Button } from '@/components/ui/button';
import { OrganizationChooser } from '@/components/organization-chooser';
import { showsAllOrganizations } from '@/lib/billing-summary';
import { PageSkeleton } from '@/components/ui/skeleton';
import { UsageMeter } from '@/components/usage-meter';
import { enforcementSentence } from '@/lib/plan-resources';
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
  metric: string;
  limit: string | null;
  mode: 'off' | 'warn' | 'enforce';
}

const bytesOrNull = (v: string | null) => (v ? parseInt(v, 10) : null);

export default function UsagePage() {
  const { activeTeamId, refreshKey, teams } = useDashboard();
  const { viewTeamId } = useViewTeam();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [plan, setPlan] = useState<PlanLimits | null>(null);
  const [limits, setLimits] = useState<{ exempt: boolean; metrics: LimitMetric[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const upgradeHref = billingPlansPath(teams.find((t) => t.id === activeTeamId));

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
        title="Usage"
        description={<>Current use of your plan&apos;s limits</>}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={upgradeHref}>Upgrade</Link>
          </Button>
        }
      />
      {usage && plan ? (
        <div data-tour="usage-meters" className="rounded-md border bg-card p-6">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <UsageMeter upgradeHref={upgradeHref} label="Projects" current={usage.projectCount} max={plan.maxProjects} />
            <UsageMeter upgradeHref={upgradeHref} label="Team Members" current={usage.memberCount} max={plan.maxTeamMembers} />
            <UsageMeter upgradeHref={upgradeHref} label="Storage" current={parseInt(usage.storageBytes || '0', 10)} max={bytesOrNull(plan.maxStorageBytes)} format="bytes" />
            <UsageMeter upgradeHref={upgradeHref} label="Database Size" current={parseInt(usage.dbSizeBytes || '0', 10)} max={bytesOrNull(plan.maxDbSizeBytes)} format="bytes" />
            <UsageMeter upgradeHref={upgradeHref} label="API Requests (this month)" current={usage.apiRequestsMonth} max={plan.maxApiRequests} />
            <UsageMeter upgradeHref={upgradeHref} label="Bandwidth (this month)" current={parseInt(usage.bandwidthMonth || '0', 10)} max={bytesOrNull(plan.maxBandwidthBytes)} format="bytes" />
            <UsageMeter upgradeHref={upgradeHref} label="Monthly active users" current={usage.mauCount ?? 0} max={plan.maxMau} />
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            Database size is measured every hour and file storage every 6 hours (and after an import); requests,
            bandwidth and monthly active users update continuously. Sizes use binary units: 1 GB = 1,024 MB =
            1,073,741,824 bytes.
            {usage.lastCalculatedAt && !Number.isNaN(Date.parse(usage.lastCalculatedAt)) && (
              <>
                {' '}Last measured{' '}
                <time dateTime={usage.lastCalculatedAt}>{new Date(usage.lastCalculatedAt).toLocaleString()}</time>.
              </>
            )}
          </p>
          {limits && !limits.exempt && (
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {limits.metrics
                .filter((m) => m.limit !== null)
                .map((m) => (
                  <li key={m.metric}>{enforcementSentence(m.metric as never, m.mode)}</li>
                ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Usage is not available for this organization.</p>
      )}
      {activeTeamId && <FunctionsUsageCard teamId={activeTeamId} />}
    </div>
  );
}
