'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { UsageMeter } from '@/components/usage-meter';
import type { TeamFunctionsUsage } from '@/lib/functions';

/**
 * The Functions line of the Usage page (Stage 19): calls this month per project with Functions on, against the plan's
 * monthly calls per project. Hidden while Functions is closed on the server (404) or no project has it on.
 */
export function FunctionsUsageCard({ teamId }: { teamId: string }) {
  const t = useTranslations('functionsUsage');
  const [usage, setUsage] = useState<TeamFunctionsUsage | null>(null);
  useEffect(() => {
    let cancelled = false;
    api.functions
      .teamUsage(teamId)
      .then((u) => !cancelled && setUsage(u))
      .catch(() => !cancelled && setUsage(null));
    return () => {
      cancelled = true;
    };
  }, [teamId]);

  if (!usage || usage.projects.length === 0) return null;
  return (
    <section className="rounded-md border bg-card p-6" data-tour="usage-functions" aria-labelledby="usage-functions-title">
      <h2 id="usage-functions-title" className="text-title-sm text-foreground">
        {t('title')}
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {t('description', { calls: usage.limits.invocationsMonth, functions: usage.limits.functions })}
      </p>
      <div className="mt-4 grid grid-cols-1 gap-6 md:grid-cols-2">
        {usage.projects.map((p) => (
          <UsageMeter
            key={p.projectId}
            label={p.suspended ? t('suspendedProject', { name: p.name }) : p.name}
            current={Math.min(p.invocationsMonth, usage.limits.invocationsMonth)}
            max={usage.limits.invocationsMonth}
          />
        ))}
      </div>
    </section>
  );
}
