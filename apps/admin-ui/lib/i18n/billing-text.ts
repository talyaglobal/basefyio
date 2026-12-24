import type { DowngradePreview, PlanLimitFinding } from '@/lib/api';
import { formatFixed, formatUsagePair } from '@/lib/billing-format';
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

/** What happened to a plan that moves to a smaller one: on a day, or at once. */
export function planMoveText(
  move: { scheduled?: boolean; effectiveAt?: string | null },
  plan: string,
  t: Translator<'billing.change'>,
): string {
  if (!move.scheduled) return t('movedNow', { plan });
  return move.effectiveAt ? t('movesOn', { plan, date: formatDateInputValue(move.effectiveAt.slice(0, 10)) }) : t('movesLater', { plan });
}

/** The answer to a step of the student discount, by its `messageCode` (absent on older servers). */
export function studentResultText(
  res: { message: string; messageCode?: string; discountPercent?: number },
  email: string,
  t: Translator<'billing.student'>,
): string {
  return known(t, 'result', res.messageCode, res.message, { email, percent: res.discountPercent ?? 0 });
}

/** Why the last card cannot be removed: the plan needs one, or something is still owed. */
export function lastCardText(cardRequired: boolean, plan: string | undefined, t: Translator<'billing.cards'>): string {
  return cardRequired ? t('lastNeeded', { plan: plan ?? '' }) : t('lastOwed');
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
  const [used, allowed] =
    unit === 'bytes' ? formatUsagePair(Number(current), Number(limit)) : [formatNumber(Number(current)), formatNumber(Number(limit))];
  return { current: used, limit: allowed };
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

/** A line of a project's costs, by its `key`. A size is the server's ("1.25 GB"), its decimals written as in the language. */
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
        : line.detail.replace(/^\d+\.(\d+)(?= [KMGT]?B$)/, (size, decimals: string) => formatFixed(Number(size), decimals.length));
  return { label: known(t, 'row.line', line.key, line.label), detail };
}
