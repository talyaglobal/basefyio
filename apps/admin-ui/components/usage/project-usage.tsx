'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { UsageMetric, UsageRange } from '@/lib/usage-history';
import { useSection } from '@/lib/use-section';
import { UsageOverTime, preloadUsageChart } from './usage-over-time';

/** The usage chart of one project. Nothing at all for a role that does not see usage. */
export function ProjectUsage({ projectId }: { projectId: string }) {
  const [range, setRange] = useState<UsageRange | null>(null);
  const [metric, setMetric] = useState<UsageMetric | null>(null);
  const history = useSection(`${projectId}|${range ?? ''}`, projectId, () => api.billing.usageHistory({ projectId }, range ?? undefined));
  useEffect(preloadUsageChart, []);
  if (history.status === 'denied') return null;
  return <UsageOverTime section={history} onRetry={history.reload} range={range} onRange={setRange} metric={metric} onMetric={setMetric} />;
}
