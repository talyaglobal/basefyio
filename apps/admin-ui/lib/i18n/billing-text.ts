import type { DowngradePreview, PlanLimitFinding } from '@/lib/api';
import { formatUsageSize } from '@/lib/billing-format';
import { formatMoney } from '@/lib/billing-summary';
import { formatDateInputValue, formatNumber } from '@/lib/format';
import { PLAN_NAME } from '@/lib/plan-display';
import type { Translator } from '@/lib/i18n/translator';
import type { CustomerCostLine, CustomerProjectCost } from '@/lib/types';

type Values = Record<string, string | number>;
type Loose = ((key: string, values?: Values) => string) & { has(key: string): boolean };

/** The text of a key that is only known at run time, or the server's English when the catalog has none. */
function known(t: unknown, group: string, key: string | undefined, english: string, values?: Values): string {
  const path = `${group}.${key}`;
  const loose = t as Loose;
  if (!key || !/^\w+$/.test(key) || !loose.has(path)) return english;
  const shown = loose(path, values);
  // A message whose value is missing answers with its key.
  return shown && !shown.endsWith(path) ? shown : english;
}

/** A step of the move to Free: its title by `key`, its sentence by `detailCode` (absent on older servers). */
export function downgradeStepText(
  step: DowngradePreview['steps'][number],
  preview: Pick<DowngradePreview, 'targetPlan' | 'currentPlan' | 'outstanding' | 'currency' | 'effectiveAt'>,
  t: Translator<'billing.downgrade'>,
): { title: string; detail: string } {
  // Billing never stops at a text: whatever is missing leaves the server's sentence.
  const values: Values = { plan: preview.targetPlan?.displayName ?? PLAN_NAME.free };
  if (preview.currentPlan) values.currentPlan = preview.currentPlan.displayName;
  if (preview.outstanding) values.amount = formatMoney(preview.outstanding.total, preview.currency);
  if (preview.effectiveAt) values.date = formatDateInputValue(preview.effectiveAt.slice(0, 10));
  return {
    title: known(t, 'step', step.key, step.title, values),
    detail: known(t, 'stepDetail', step.detailCode, step.detail, values),
  };
}

/** What a plan limit is called and what to do about it, by its `resource`. */
export function planLimitText(limit: PlanLimitFinding, t: Translator<'billing.downgrade'>): { label: string; hint: string } {
  return {
    label: known(t, 'limit', limit.resource, limit.label),
    hint: known(t, 'limitHint', limit.resource, limit.hint),
  };
}

/** What is used and what the plan allows, as sizes or as numbers. */
export function planLimitAmounts({ unit, current, limit }: PlanLimitFinding): { current: string; limit: string } {
  const amount = (n: string) => (unit === 'bytes' ? formatUsageSize(n) : formatNumber(Number(n)));
  return { current: amount(current), limit: amount(limit) };
}

/**
 * The `{limits}` of a refused move to a smaller plan (`over_plan_limits`, `over_free_limits`): every limit in the way,
 * for the `values` of `errorText`. Nothing for any other error, and for a server that does not send the limits:
 * its own sentence, which names them, is shown then.
 */
export function overLimitValues(err: unknown, t: Translator<'billing.downgrade'>): { limits: string } | undefined {
  const limits = (err as { details?: { limits?: PlanLimitFinding[] } } | null | undefined)?.details?.limits;
  if (!Array.isArray(limits) || !limits.length) return undefined;
  return { limits: limits.map((l) => t('limitUsed', { resource: planLimitText(l, t).label, ...planLimitAmounts(l) })).join('; ') };
}

/** A line of a project's costs, by its `key`. A size stays as the server wrote it: a number and its unit. */
export function costLineText(
  line: CustomerCostLine,
  project: Pick<CustomerProjectCost, 'computeTier'>,
  t: Translator<'costs'>,
): { label: string; detail: string } {
  const detail =
    line.key === 'compute' && line.unit === 'hours'
      ? t('row.computeHours', { tier: project.computeTier, hours: Math.round(line.quantity) })
      : line.key === 'api_requests' && line.unit === 'requests'
        ? t('requests', { count: line.quantity })
        : line.detail;
  return { label: known(t, 'row.line', line.key, line.label), detail };
}
