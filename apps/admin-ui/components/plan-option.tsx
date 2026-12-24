'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { ENTERPRISE_CONTACT_HREF } from '@/lib/plan-resources';
import { formatPlanPrice } from '@/lib/billing-format';
import { planLimitRows, type DisplayPlan } from '@/lib/plan-display';
import type { LaunchPricing } from '@/lib/types';

/**
 * One selectable plan, laid out like the website's pricing cards: name, launch label, price, the
 * regular price, and the same six limits. Enterprise reads as a starting price, with the assessment
 * link for anything above its starting limits. The launch label and the regular price show only
 * while the launch is active, so after it ends only what is charged remains.
 */
export function PlanOption({
  plan,
  launch,
  selected,
  onSelect,
  compact = false,
  disabledNote,
}: {
  plan: DisplayPlan;
  launch: LaunchPricing | null;
  selected: boolean;
  onSelect: () => void;
  /** Name and price only, for narrow places such as the sign-up form; the limits are on the pricing page. */
  compact?: boolean;
  /** When set, the plan cannot be picked and this sentence says why. */
  disabledNote?: string;
}) {
  const t = useTranslations('common.planOption');
  const free = plan.priceMonthly <= 0;
  const enterprise = plan.name === 'enterprise';
  const special = !!launch?.active && (plan.name === 'pro' || enterprise);

  return (
    <div
      className={cn(
        'flex flex-col rounded-lg border bg-card p-4 transition-colors',
        selected ? 'border-primary bg-selected ring-1 ring-primary' : 'hover:bg-accent/40',
        disabledNote && 'opacity-60',
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-disabled={disabledNote ? true : undefined}
        onClick={disabledNote ? undefined : onSelect}
        className="flex flex-1 flex-col text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="text-sm font-semibold">{plan.displayName}</span>
        {special ? <span className="mt-1 text-xs font-medium text-brand-text">{t('launchPrice')}</span> : null}
        <span className="mt-3 flex flex-wrap items-baseline gap-x-1.5">
          {enterprise ? <span className="text-xs text-muted-foreground">{t('startingAt')}</span> : null}
          <span className="text-2xl font-semibold tabular-nums">{formatPlanPrice(Math.max(0, plan.priceMonthly))}</span>
          {special && enterprise ? (
            <s className="text-sm tabular-nums text-muted-foreground/70">
              <span className="sr-only">{t('regularStartingPrice')} </span>
              {formatPlanPrice(launch!.enterpriseRegularFromUsd * 100)}
            </s>
          ) : null}
          <span className="text-xs text-muted-foreground">{t('perMonth')}</span>
        </span>
        {special && plan.name === 'pro' ? (
          <span className="mt-1 text-xs text-muted-foreground">{t('regularPrice', { price: formatPlanPrice(launch!.proRegularUsd * 100) })}</span>
        ) : null}
        {compact ? null : <dl className="mt-3 divide-y divide-border border-y border-border text-xs">
          {planLimitRows(plan).map(([limit, value]) => (
            <div key={limit} className="flex items-baseline justify-between gap-3 py-1.5">
              <dt className="text-muted-foreground">{t(`limit.${limit}`)}</dt>
              <dd className="whitespace-nowrap font-medium tabular-nums">{value ?? t('limit.none')}</dd>
            </div>
          ))}
        </dl>}
      </button>
      {disabledNote ? <p className="mt-3 text-xs text-muted-foreground">{disabledNote}</p> : null}
      {enterprise && !compact ? (
        <p className="mt-3 text-xs text-muted-foreground">
          {t.rich('needMore', {
            link: (words) => (
              <a href={ENTERPRISE_CONTACT_HREF} target="_blank" rel="noopener noreferrer" className="text-link underline-offset-4 hover:underline">
                {words}
              </a>
            ),
          })}
        </p>
      ) : null}
    </div>
  );
}
