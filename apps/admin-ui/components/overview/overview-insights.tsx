'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { BusiestProjects } from '@/components/usage/busiest-projects';
import { UsageOverTime, preloadUsageChart } from '@/components/usage/usage-over-time';
import type { OverviewActivityItem } from '@/lib/types';
import { firstMetric, shownMetrics, type AttentionList, type PlanUsage, type UsageHistory, type UsageMetric, type UsageRange } from '@/lib/usage-history';
import { useSection, type Section } from '@/lib/use-section';
import { cn } from '@/lib/utils';
import { ActivityCard } from './activity-card';
import { AttentionCard } from './attention-card';
import { PlanUsageCard } from './plan-usage-card';

/** As many as fill the column beside the charts. */
const ACTIVITIES = 6;

type Loaded<T> = Section<T> & { reload: () => void };

/**
 * The parts of the Overview about what the projects do. Each loads on its own, so a slow or failing one never holds
 * the others. `scope` is an organization or `all`; `refreshKey` changes when the lists of the page are read again.
 */
export function OverviewInsights({ scope, refreshKey }: { scope: string; refreshKey: number }) {
  const [range, setRange] = useState<UsageRange | null>(null);
  const [metric, setMetric] = useState<UsageMetric | null>(null);
  const key = `${scope}|${refreshKey}`;
  const history = useSection(`${key}|${range ?? ''}`, scope, () => api.billing.usageHistory({ teamId: scope }, range ?? undefined));
  const plan = useSection(key, scope, () => api.billing.planUsage(scope));
  const attention = useSection(key, scope, () => api.overview.attention(scope));
  const activity = useSection(key, scope, () => api.overview.activity(scope, ACTIVITIES));
  useEffect(preloadUsageChart, []);
  return <OverviewSections {...{ history, plan, attention, activity, range, metric }} onRange={setRange} onMetric={setMetric} />;
}

export function OverviewSections({ history, plan, attention, activity, range, onRange, metric, onMetric }: {
  history: Loaded<UsageHistory>;
  plan: Loaded<PlanUsage>;
  attention: Loaded<AttentionList>;
  activity: Loaded<{ items: OverviewActivityItem[] }>;
  range: UsageRange | null;
  onRange: (range: UsageRange) => void;
  metric: UsageMetric | null;
  onMetric: (metric: UsageMetric) => void;
}) {
  const usageHidden = history.status === 'denied';
  const planHidden = plan.status === 'denied';
  // One line that usage did not load needs no column of its own.
  const columns = !usageHidden && history.status !== 'failed';
  const data = history.status === 'ready' ? history.data : null;
  const current = data ? (metric && shownMetrics(data).includes(metric) ? metric : firstMetric(data)) : 'requests';

  return (
    <div className="space-y-4 [container-type:inline-size]">
      <AttentionCard section={attention} plan={plan} onRetry={attention.reload} />
      <div className={cn('grid items-start gap-4', columns && 'wider:grid-cols-3')}>
        {!usageHidden && (
          <div className={cn('grid min-w-0 gap-4', columns && 'wider:col-span-2')}>
            <div className="min-w-0" data-tour="overview-usage">
              <UsageOverTime section={history} onRetry={history.reload} range={range} onRange={onRange} metric={metric} onMetric={onMetric} />
            </div>
            <BusiestProjects section={history} metric={current} />
          </div>
        )}
        <div className={cn('grid min-w-0 gap-4', !planHidden && 'wide:grid-cols-2', !planHidden && columns && 'wider:grid-cols-1')}>
          {!planHidden && <PlanUsageCard section={plan} onRetry={plan.reload} />}
          <ActivityCard section={activity} onRetry={activity.reload} />
        </div>
      </div>
    </div>
  );
}
