// The usage meters of the Usage page: one bar per plan limit.
import Link from 'next/link';

function formatBytes(bytesStr: string | number | null): string {
  if (!bytesStr) return '0 B';
  const bytes = typeof bytesStr === 'string' ? parseInt(bytesStr, 10) : bytesStr;
  if (bytes === 0) return '0 B';
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${sizes[i]}`;
}

function formatNumber(n: number | null): string {
  if (n === null) return 'Unlimited';
  return n.toLocaleString('en-US');
}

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
  const percentage = max ? Math.min((current / max) * 100, 100) : 0;
  const isNearLimit = max ? percentage >= 80 : false;
  const isAtLimit = max ? percentage >= 100 : false;

  return (
    <div className="space-y-2">
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className={isAtLimit ? 'text-destructive' : isNearLimit ? 'text-warning-text' : 'text-foreground'}>
          {format === 'bytes' ? formatBytes(current) : formatNumber(current)}
          {' / '}
          {max === null ? 'Unlimited' : format === 'bytes' ? formatBytes(max) : formatNumber(max)}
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
          Limit reached.{' '}
          <Link href={upgradeHref} className="font-medium underline underline-offset-2">
            Upgrade
          </Link>{' '}
          to raise it.
        </p>
      ) : isNearLimit ? (
        <p className="text-xs text-warning-text">
          {Math.floor(percentage)}% of the limit used.{' '}
          <Link href={upgradeHref} className="font-medium underline underline-offset-2">
            Upgrade
          </Link>{' '}
          before you reach it.
        </p>
      ) : null}
    </div>
  );
}
