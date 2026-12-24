'use client';

import { customerPlanLabel } from '@/lib/plan-label';
import { useMemo, useState } from 'react';
import { projectStatusText } from '@/lib/project-status';
import { formatBytes, formatNumber } from '@/lib/format';
import { costLineText } from '@/lib/i18n/billing-text';
import { formatCost, formatRate } from '@/lib/billing-format';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, Info } from 'lucide-react';
import type { CustomerProjectCost, TeamCostReport } from '@/lib/types';
import { reconciliationRows } from '@/lib/usage-reconciliation';
import { FormSelect } from '@/components/ui/form-select';

type SortKey = 'cost' | 'projected' | 'name';

function sortProjects(projects: CustomerProjectCost[], by: SortKey): CustomerProjectCost[] {
  const list = [...projects];
  if (by === 'name') return list.sort((a, b) => a.name.localeCompare(b.name));
  return list.sort((a, b) => (by === 'cost' ? b.amountUsd - a.amountUsd : b.projectedUsd - a.projectedUsd));
}

function StatusPill({ status }: { status: string }) {
  const t = useTranslations('common.projectState');
  if (status === 'ACTIVE') return null;
  return (
    <span className="rounded-xs bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning-text">
      {projectStatusText(status, t)}
    </span>
  );
}

function ProjectRow({
  project,
  expanded,
  onToggle,
}: {
  project: CustomerProjectCost;
  expanded: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations('costs.row');
  const tCosts = useTranslations('costs');
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <>
      <tr
        className="cursor-pointer border-b hover:bg-muted/40 transition-colors"
        onClick={onToggle}
      >
        <td className="py-2.5 pr-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggle(); }}
              aria-expanded={expanded}
              aria-label={t(expanded ? 'hide' : 'show', { name: project.name })}
              className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Chevron className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>
            <Link
              href={`/dashboard/projects/${project.projectId}`}
              className="font-medium text-foreground hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              {project.name}
            </Link>
            <span className="whitespace-nowrap rounded-xs bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {t('compute', { tier: project.computeTier })}
            </span>
            <StatusPill status={project.status} />
          </div>
        </td>
        <td className="py-2.5 pr-3 whitespace-nowrap text-right tabular-nums text-foreground">{formatCost(project.amountUsd)}</td>
        <td className="py-2.5 whitespace-nowrap text-right tabular-nums text-muted-foreground">{formatCost(project.projectedUsd)}</td>
      </tr>
      {expanded &&
        project.lines.map((line) => ({ line, text: costLineText(line, project, tCosts) })).map(({ line, text }) => (
          <tr key={line.key} className="border-b border-dashed last:border-solid text-muted-foreground">
            <td className="py-1.5 pl-9 pr-3">
              <span className="text-foreground/80">{text.label}</span>
              <span className="ml-2 text-xs">{text.detail}</span>
            </td>
            <td className="py-1.5 pr-3 whitespace-nowrap text-right tabular-nums">{formatCost(line.amountUsd)}</td>
            <td className="py-1.5 whitespace-nowrap text-right tabular-nums">{formatCost(line.projectedUsd)}</td>
          </tr>
        ))}
    </>
  );
}

/**
 * Per-project cost breakdown for the current billing period, shown under
 * Billing. Figures are at standard usage rates; the plan is still billed at
 * its flat price, so this is where the usage behind that price goes.
 */
export function ProjectCostsPanel({
  report,
  teamUsage,
}: {
  report: TeamCostReport | null;
  /** The team-wide Usage figures, to explain any difference from the project rows. */
  teamUsage?: { apiRequests: number; bandwidthBytes: number } | null;
}) {
  const t = useTranslations('costs');
  const format = useFormatter();
  const periodDay = (iso: string) => format.dateTime(new Date(iso), { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const rate = (n: number, unit: 'hour' | 'gbMonth' | 'gb' | 'million') => {
    const price = formatRate(n);
    return price === null ? t('rate.included') : t(`rate.${unit}`, { price });
  };
  const [expanded, setExpanded] = useState<Set<string> | null>(null);
  const [sortBy, setSortBy] = useState<SortKey>('cost');
  const [showRates, setShowRates] = useState(false);

  // Expand everything for small teams; big teams start collapsed so the table stays scannable.
  const effectiveExpanded = useMemo(() => {
    if (expanded) return expanded;
    if (!report) return new Set<string>();
    return new Set(report.projects.length <= 5 ? report.projects.map((p) => p.projectId) : []);
  }, [expanded, report]);

  const toggle = (id: string) => {
    const next = new Set(effectiveExpanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
  };

  if (!report) return null;

  const { period, projects, totals, rates } = report;
  const progress = Math.round(period.elapsedFraction * 100);
  const { inactive, otherRequests, otherBytes, hasInactive, hasOther, showTable } = reconciliationRows(report, teamUsage);

  return (
    <div data-tour="billing-project-costs" className="rounded-md border bg-card p-6">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Period + explanation */}
        <div className="lg:col-span-1 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t('title')}</h2>
            <p className="text-sm text-muted-foreground mt-1">
              {t('intro')}
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-foreground">
                {periodDay(period.start)} – {periodDay(period.end)}
              </span>
              <span className="text-muted-foreground">
                {t('daysLeft', { days: period.daysLeft })}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div className="h-full rounded-full bg-chart-1 transition-colors" style={{ width: `${progress}%` }} />
            </div>
          </div>

          <p className="text-sm text-muted-foreground">
            {t('updating', { date: periodDay(period.end) })}{' '}
            {report.plan
              ? t.rich('planNote', {
                  planName: customerPlanLabel(report.plan) ?? t('currentPlan'),
                  free: report.plan.name === 'free' ? 'yes' : 'no',
                  plan: (words) => <span className="text-foreground">{words}</span>,
                })
              : null}
          </p>

          <p className="text-xs text-muted-foreground flex items-start gap-1.5">
            <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span>
              {t('storageNote')}
              {report.storagePending ? t('storagePending') : ''}
            </span>
          </p>

          <button
            type="button"
            className="text-sm text-link hover:underline"
            onClick={() => setShowRates((v) => !v)}
          >
            {showRates ? t('hideRates') : t('showRates')}
          </button>

          {showRates && (
            <div className="rounded-lg border bg-background/50 p-3 text-xs space-y-3">
              <div>
                <div className="font-medium text-foreground mb-1.5">{t('compute')}</div>
                <table className="w-full">
                  <tbody>
                    {rates.computeTiers.map((tier) => (
                      <tr key={tier.name} className="text-muted-foreground">
                        <td className="py-0.5 pr-2 text-foreground/80">{tier.name}</td>
                        <td className="py-0.5 pr-2">
                          {t('tierSize', { vcpu: formatNumber(tier.vcpu), memory: formatNumber(tier.memoryGb) })}
                        </td>
                        <td className="py-0.5 whitespace-nowrap text-right tabular-nums">{rate(tier.hourlyUsd, 'hour')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-1 text-muted-foreground">
                  {t('sharedNote')}
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-y-1 text-muted-foreground">
                <dt className="text-foreground/80">{t('storage')}</dt>
                <dd className="whitespace-nowrap text-right tabular-nums">{rate(rates.diskUsdPerGbMonth, 'gbMonth')}</dd>
                <dt className="text-foreground/80">{t('egress')}</dt>
                <dd className="whitespace-nowrap text-right tabular-nums">{rate(rates.egressUsdPerGb, 'gb')}</dd>
                <dt className="text-foreground/80">{t('apiRequests')}</dt>
                <dd className="whitespace-nowrap text-right tabular-nums">{rate(rates.apiRequestsUsdPerMillion, 'million')}</dd>
              </dl>
            </div>
          )}
        </div>

        {/* Breakdown */}
        <div className="min-w-0 lg:col-span-2">
          {!showTable ? (
            <p className="text-sm text-muted-foreground">{t('noProjects')}</p>
          ) : (
            <div className="overflow-x-auto">
              <div className="mb-3 flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
                <label htmlFor="project-costs-sort">{t('sortBy')}</label>
                <FormSelect
                  id="project-costs-sort"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="h-8 text-xs"
>
                  <option value="cost">{t('sort.cost')}</option>
                  <option value="projected">{t('sort.projected')}</option>
                  <option value="name">{t('sort.name')}</option>
                </FormSelect>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b">
                    <th className="pb-2 pr-3 font-medium">{t('columns.project')}</th>
                    <th className="pb-2 pr-3 font-medium text-right">{t('columns.soFar')}</th>
                    <th className="pb-2 font-medium text-right">{t('columns.projected')}</th>
                  </tr>
                </thead>
                <tbody>
                  {projects.length === 0 && (
                    <tr className="border-b">
                      <td colSpan={3} className="py-3 pr-3 text-sm text-muted-foreground">
                        {t('noProjects')}
                      </td>
                    </tr>
                  )}
                  {sortProjects(projects, sortBy).map((p) => (
                    <ProjectRow
                      key={p.projectId}
                      project={p}
                      expanded={effectiveExpanded.has(p.projectId)}
                      onToggle={() => toggle(p.projectId)}
                    />
                  ))}
                  {hasInactive && (
                    <tr className="border-b align-top">
                      <td className="py-3 pr-3">
                        <div className="font-medium text-foreground">
                          {t('inactive', { count: String(inactive.projects) })}
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {[
                            inactive.apiRequests > 0 ? t('requests', { count: inactive.apiRequests }) : null,
                            inactive.bandwidthBytes > 0 ? t('traffic', { size: formatBytes(inactive.bandwidthBytes) }) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-right tabular-nums text-muted-foreground">—</td>
                      <td className="py-3 whitespace-nowrap text-right tabular-nums text-muted-foreground">—</td>
                    </tr>
                  )}
                  {hasOther && (
                    <tr className="border-b align-top">
                      <td className="py-3 pr-3">
                        <div className="font-medium text-foreground">{t('otherUsage')}</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {[
                            otherRequests > 0 ? t('requests', { count: otherRequests }) : null,
                            otherBytes > 0 ? t('traffic', { size: formatBytes(otherBytes) }) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap text-right tabular-nums text-muted-foreground">—</td>
                      <td className="py-3 whitespace-nowrap text-right tabular-nums text-muted-foreground">—</td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-b">
                    <td className="py-3 pr-3 font-semibold text-foreground">{t('totalSoFar')}</td>
                    <td className="py-3 pr-3 whitespace-nowrap text-right font-semibold tabular-nums text-foreground">
                      {formatCost(totals.amountUsd)}
                    </td>
                    <td />
                  </tr>
                  <tr>
                    <td className="py-3 pr-3 font-semibold text-foreground">{t('totalProjected')}</td>
                    <td />
                    <td className="py-3 whitespace-nowrap text-right font-semibold tabular-nums text-foreground">
                      {formatCost(totals.projectedUsd)}
                    </td>
                  </tr>
                </tfoot>
              </table>
              {(hasInactive || hasOther) && (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t('footnote', { other: hasOther ? 'yes' : 'no' })}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
