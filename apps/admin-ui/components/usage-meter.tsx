// The usage meters of the Usage page: one bar per plan limit.
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatUsageSize } from '@/lib/billing-format';
import { formatNumber } from '@/lib/format';

export function UsageMeter({
  label,
  current,
  max,
  format = 'number',
  upgradeHref = '/dashboard/billing#plans',
}: {
  label: string;
  current: number;
  max: number | null;
  format?: 'number' | 'bytes';
  /** Where the Upgrade link goes: the plans block of the organization's billing page. */
  upgradeHref?: string;
}) {
  const t = useTranslations('usageMeter');
  const percentage = max ? Math.min((current / max) * 100, 100) : 0;
  const isNearLimit = max ? percentage >= 80 : false;
  const isAtLimit = max ? percentage >= 100 : false;

  const upgradeLink = (words: ReactNode) => (
    <Link href={upgradeHref} className="font-medium underline underline-offset-2">
      {words}
    </Link>
  );

  return (
    <div className="space-y-2">
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className={isAtLimit ? 'text-destructive' : isNearLimit ? 'text-warning-text' : 'text-foreground'}>
          {format === 'bytes' ? formatUsageSize(current) : formatNumber(current)}
          {' / '}
          {max === null ? t('unlimited') : format === 'bytes' ? formatUsageSize(max) : formatNumber(max)}
        </span>
      </div>
      {max !== null && (
        <div className="h-2 bg-muted rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-colors ${
              isAtLimit ? 'bg-destructive' : isNearLimit ? 'bg-warning' : 'bg-chart-1'
            }`}
            style={{ width: `${percentage}%` }}
          />
        </div>
      )}
      {isAtLimit ? (
        <p className="text-xs text-destructive">
          {t.rich('atLimit', { link: upgradeLink })}
        </p>
      ) : isNearLimit ? (
        <p className="text-xs text-warning-text">
          {t.rich('nearLimit', { percent: Math.floor(percentage), link: upgradeLink })}
        </p>
      ) : null}
    </div>
  );
}
