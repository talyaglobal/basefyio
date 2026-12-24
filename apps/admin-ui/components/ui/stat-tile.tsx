import type { LucideIcon } from 'lucide-react';
import { TrendingUp, TrendingDown, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Skeleton } from './skeleton';
import { IconTile, type IconTone } from './icon-tile';

/** StatTile. Color follows MEANING (better/worse), not direction. Use inside <StatStrip> for hairline-separated rows. */
export function StatTile({ label, icon: Icon, tone = 'brand', value, unit, delta, trend, usage, loading }: {
  label: string; icon?: LucideIcon; tone?: IconTone; value: string; unit?: string;
  delta?: string; trend?: 'better' | 'worse' | 'flat'; usage?: number; loading?: boolean;
}) {
  const t = useTranslations('common.ui');
  if (loading) return <div aria-busy="true" className="flex flex-col gap-2.5 bg-card p-4"><Skeleton className="h-3 w-3/5" /><Skeleton className="h-8 w-4/5" /><Skeleton className="h-3 w-1/2" /></div>;
  const warn = usage !== undefined && usage >= 80;
  const deltaTone = warn ? 'text-warning-text' : trend === 'better' ? 'text-success-text' : trend === 'worse' ? 'text-danger-text' : 'text-muted-foreground';
  const T = warn ? TriangleAlert : trend === 'worse' ? TrendingDown : TrendingUp;
  return (
    <div className="flex flex-col gap-1.5 bg-card p-4">
      <span className="flex items-center gap-2 text-body-sm text-muted-foreground">{Icon && <IconTile icon={Icon} tone={tone} size="sm" />}{label}</span>
      <span className="flex items-baseline gap-1.5"><span className="text-title-lg tabular-nums">{value}</span>{unit && <span className="text-body-sm text-muted-foreground">{unit}</span>}</span>
      {usage !== undefined && <div role="progressbar" aria-label={t('used', { label })} aria-valuenow={usage} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-muted"><div className={cn('h-full rounded-full', warn ? 'bg-warning' : 'bg-primary')} style={{ width: `${usage}%` }} /></div>}
      {delta && <span className={cn('flex items-center gap-1 text-caption', deltaTone)}>{trend !== 'flat' && <T className="size-3" aria-hidden />}{delta}</span>}
    </div>
  );
}
export const StatStrip = ({ children, min = 200 }: { children: React.ReactNode; min?: number }) => (
  <div className="grid gap-px overflow-hidden rounded-md border bg-border" style={{ gridTemplateColumns: `repeat(auto-fit,minmax(${min}px,1fr))` }}>{children}</div>
);
