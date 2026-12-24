'use client';

import { customerPlanLabel } from '@/lib/plan-label';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Server } from 'lucide-react';
import { IconTile } from '@/components/ui/icon-tile';
import { api } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/format';
import type { MeteredResource, ProjectResources } from '@/lib/types';
import { PRICING_DOCS_URL } from '@/lib/plan-resources';

interface ProjectResourcesCardProps {
  projectId: string;
  /** The connection endpoint the project already shows (the pooler's public host). */
  host: string;
  port: number;
}

function Meter({ label, m, note }: { label: string; m: MeteredResource; note: string }) {
  const t = useTranslations('projectsOverview.resources');
  const unlimited = m.limitBytes === null;
  const used = formatBytes(m.organizationBytes);
  const pct = unlimited || !m.limitBytes ? 0 : Math.min(100, (m.organizationBytes / m.limitBytes) * 100);
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">
        <span className="text-foreground">
          {t('inProject', { size: formatBytes(m.projectBytes) })}
        </span>
        <span className="text-muted-foreground">
          {' · '}
          {unlimited ? t('ofUnlimited', { used }) : t('ofLimit', { used, limit: formatBytes(m.limitBytes) })}
        </span>
        {!unlimited && (
          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              className={`h-full rounded-full ${pct >= 90 ? 'bg-destructive' : 'bg-chart-1'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {note}
          {m.measuredAt ? ` ${t('measured', { date: formatDateTime(m.measuredAt) })}` : ''}
        </p>
      </dd>
    </div>
  );
}

/** Overview card: where the project runs, what compute it has, and its size against the plan's limits. */
export function ProjectResourcesCard({ projectId, host, port }: ProjectResourcesCardProps) {
  const t = useTranslations('projectsOverview.resources');
  const tPlan = useTranslations('projectsPlan');
  const [res, setRes] = useState<ProjectResources | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    api.projects
      .resources(projectId)
      .then((r) => { if (!cancelled) setRes(r); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [projectId]);

  const plan = customerPlanLabel(res?.plan);

  return (
    <div className="overflow-hidden rounded-md border bg-card" data-testid="project-resources">
      <div className="flex items-center justify-between gap-2 border-b bg-subtle px-4 py-3">
        <div className="flex items-center gap-2.5 text-title-sm text-foreground">
          <IconTile icon={Server} tone="brand" size="sm" />
          {plan ? t('titleOnPlan', { plan }) : t('title')}
        </div>
        <a
          href={PRICING_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs font-medium text-link underline-offset-2 hover:underline"
        >
          {tPlan('pricing')}
        </a>
      </div>

      {failed && <p className="px-4 py-3 text-sm text-muted-foreground">{t('unavailable')}</p>}
      {!res && !failed && <p className="px-4 py-3 text-sm text-muted-foreground">{t('loading')}</p>}

      {res && (
        <dl className="grid gap-x-8 gap-y-4 p-4 text-sm md:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">{t('connection')}</dt>
            <dd className="mt-0.5 font-mono text-foreground break-all">
              {host}:{port}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{tPlan('region')}</dt>
            <dd className="mt-0.5 text-foreground">
              {tPlan('regionDefault')}
            </dd>
          </div>
          <div className="md:col-span-2">
            <dt className="text-muted-foreground">{tPlan('compute')}</dt>
            <dd className="mt-0.5">
              {res.compute.reserved ? (
                <span className="text-foreground">
                  {tPlan('dedicatedCompute', { size: res.compute.label, vcpu: res.compute.vcpu ?? 0, memory: res.compute.memoryGb ?? 0 })}
                </span>
              ) : (
                <span className="text-muted-foreground">
                  <span className="text-foreground">{t('shared')}</span> {tPlan('sharedCompute')}
                </span>
              )}
            </dd>
          </div>
          <Meter label={tPlan('databaseSize')} m={res.database} note={tPlan('databaseLimit')} />
          <Meter label={tPlan('fileStorage')} m={res.storage} note={tPlan('fileLimit')} />
          <div className="md:col-span-2 text-xs text-muted-foreground">
            {tPlan('storageBilling')}
            {res.uncapped ? ` ${t('uncapped')}` : ''}
          </div>
        </dl>
      )}
    </div>
  );
}
