import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** Skeleton — the only loading pattern for routes and sections (loading.tsx). Spinners live inside Button only. */
export function Skeleton({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('rounded-xs bg-muted', className)} {...p} />;
}

/** Drop into any app/dashboard loading.tsx */
export function PageSkeleton({ rows = 8 }: { rows?: number }) {
  const t = useTranslations('common.ui');
  return (
    <div aria-busy="true" className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-6">
      <span className="sr-only">{t('loadingPage')}</span>
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-1 flex-col gap-2"><Skeleton className="h-3 w-36" /><Skeleton className="h-6 w-56" /><Skeleton className="h-3.5 w-[min(420px,80%)]" /></div>
        <Skeleton className="h-control w-28 rounded-md" />
      </div>
      <div className="flex gap-2"><Skeleton className="h-control-sm w-64 rounded-md" /><Skeleton className="h-control-sm w-24 rounded-md" /></div>
      <div className="overflow-hidden rounded-md border bg-card">
        <div className="h-9 border-b bg-subtle" />
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex h-11 items-center gap-4 border-b px-4">
            <Skeleton className="size-4" /><Skeleton className="h-3" style={{ width: `${38 + (i * 17) % 40}%` }} /><Skeleton className="h-3" style={{ width: `${18 + (i * 11) % 30}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A table placeholder: a header row and `rows` body rows of 44px, `columns` cells each. Use it
 * where a list or table loads, so the real table lands in the same place (no spinner, no jump).
 */
export function TableSkeleton({ rows = 8, columns = 5, label, className }: { rows?: number; columns?: number; label?: string; className?: string }) {
  const t = useTranslations('common.ui');
  return (
    <div role="status" aria-busy="true" className={cn('overflow-hidden rounded-md border', className)}>
      <span className="sr-only">{label ?? t('loadingPage')}</span>
      <div className="flex h-9 items-center gap-4 border-b bg-muted/50 px-4">
        {Array.from({ length: columns }, (_, c) => <Skeleton key={c} className="h-3 flex-1" style={{ maxWidth: c === 0 ? 160 : 96 }} />)}
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-11 items-center gap-4 border-b px-4 last:border-0">
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} className="h-3 flex-1" style={{ maxWidth: c === 0 ? `${140 + ((i * 37) % 80)}px` : `${56 + ((i * 13 + c * 29) % 48)}px` }} />
          ))}
        </div>
      ))}
    </div>
  );
}
