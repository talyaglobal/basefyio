import type { LucideIcon } from 'lucide-react';
import { TrendingUp, TrendingDown, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Skeleton } from './skeleton';

/** StatTile. Color follows MEANING (better/worse), not direction. Use inside <StatStrip> for hairline-separated rows. */
export function StatTile({ label, icon: Icon, value, unit, delta, trend, usage, loading }: {
  label: string; icon?: LucideIcon; value: string; unit?: string;
  delta?: string; trend?: 'better' | 'worse' | 'flat'; usage?: number; loading?: boolean;
}) {
  if (loading) return <div aria-busy="true" className="flex flex-col gap-2.5 bg-card p-4"><Skeleton className="h-3 w-3/5" /><Skeleton className="h-8 w-4/5" /><Skeleton className="h-3 w-1/2" /></div>;
  const warn = usage !== undefined && usage >= 80;
  const tone = warn ? 'text-warning-text' : trend === 'better' ? 'text-success-text' : trend === 'worse' ? 'text-danger-text' : 'text-muted-foreground';
  const T = warn ? TriangleAlert : trend === 'worse' ? TrendingDown : TrendingUp;
  return (
    <div className="flex flex-col gap-1.5 bg-card p-4">
      <span className="flex items-center gap-1.5 text-body-sm text-muted-foreground">{Icon && <Icon className="size-3.5" aria-hidden />}{label}</span>
      <span className="flex items-baseline gap-1.5"><span className="text-title-lg tabular-nums">{value}</span>{unit && <span className="text-body-sm text-muted-foreground">{unit}</span>}</span>
      {usage !== undefined && <div role="progressbar" aria-label={`${label} used`} aria-valuenow={usage} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-muted"><div className={cn('h-full rounded-full', warn ? 'bg-warning' : 'bg-primary')} style={{ width: `${usage}%` }} /></div>}
      {delta && <span className={cn('flex items-center gap-1 text-caption', tone)}>{trend !== 'flat' && <T className="size-3" aria-hidden />}{delta}</span>}
    </div>
  );
}
export const StatStrip = ({ children, min = 200 }: { children: React.ReactNode; min?: number }) => (
  <div className="grid gap-px overflow-hidden rounded-md border bg-border" style={{ gridTemplateColumns: `repeat(auto-fit,minmax(${min}px,1fr))` }}>{children}</div>
);
