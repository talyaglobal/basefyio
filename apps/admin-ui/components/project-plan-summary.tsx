'use client';

import { Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ComputeOptions } from '@/lib/types';
import { PRICING_DOCS_URL, limitSize, type PlanLimits } from '@/lib/plan-resources';

interface ProjectPlanSummaryProps {
  planDisplayName: string | null;
  limits: PlanLimits | null;
  compute: ComputeOptions['tiers'][number] | null;
}

/** "What you get": what a new project on the selected organization's plan gets and costs. */
export function ProjectPlanSummary({ planDisplayName, limits, compute }: ProjectPlanSummaryProps) {
  const t = useTranslations('projectsPlan');
  const dedicated = compute !== null && compute.vcpu !== null;
  const limitText = (bytes: string | number | null | undefined) => {
    const size = limitSize(bytes);
    return size === null ? t('summary.unlimited') : t('summary.limit', { size });
  };
  return (
    <div className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground" data-testid="plan-summary">
      <p className="mb-1.5 flex items-center gap-1.5 font-medium text-foreground">
        <Info className="h-3.5 w-3.5" />
        {planDisplayName ? t('summary.titleOnPlan', { plan: planDisplayName }) : t('summary.title')}
      </p>
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1">
        <dt>{t('region')}</dt>
        <dd className="text-foreground">{t('regionDefault')}</dd>
        <dt>{t('compute')}</dt>
        <dd>
          {dedicated ? (
            <span className="text-foreground">
              {t('dedicatedCompute', { size: compute.label, vcpu: compute.vcpu ?? 0, memory: compute.memoryGb ?? 0 })}
            </span>
          ) : (
            <span>{t('sharedCompute')}</span>
          )}
        </dd>
        <dt>{t('databaseSize')}</dt>
        <dd className="text-foreground">
          {limits ? limitText(limits.maxDbSizeBytes) : t('summary.limitUnknown')}
        </dd>
        <dt>{t('fileStorage')}</dt>
        <dd className="text-foreground">
          {limits ? limitText(limits.maxStorageBytes) : t('summary.limitUnknown')}
        </dd>
        <dt>{t('summary.billing')}</dt>
        <dd>{t('storageBilling')}</dd>
        <dt>{t('summary.atLimit')}</dt>
        <dd>
          {t('fileLimit')} {t('databaseLimit')}
        </dd>
      </dl>
      <p className="mt-2">
        <a
          href={PRICING_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-link underline-offset-2 hover:underline"
        >
          {t('pricing')}
        </a>
      </p>
    </div>
  );
}
