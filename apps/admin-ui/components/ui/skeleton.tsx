import { cn } from '@/lib/utils';

/** Skeleton — the only loading pattern for routes and sections (loading.tsx). Spinners live inside Button only. */
export function Skeleton({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('animate-pulse rounded-xs bg-muted', className)} {...p} />;
}

/** Drop into any app/dashboard loading.tsx */
export function PageSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-busy="true" className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-6">
      <span className="sr-only">Loading…</span>
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-1 flex-col gap-2"><Skeleton className="h-3 w-36" /><Skeleton className="h-6 w-56" /><Skeleton className="h-3.5 w-[min(420px,80%)]" /></div>
        <Skeleton className="h-control w-28 rounded-md" />
      </div>
      <div className="flex gap-2"><Skeleton className="h-control-sm w-64 rounded-md" /><Skeleton className="h-control-sm w-24 rounded-md" /></div>
      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="h-9 border-b bg-muted/60" />
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="flex h-11 items-center gap-4 border-b px-4">
            <Skeleton className="size-4" /><Skeleton className="h-3" style={{ width: `${38 + (i * 17) % 40}%` }} /><Skeleton className="h-3" style={{ width: `${18 + (i * 11) % 30}%` }} />
          </div>
        ))}
      </div>
    </div>
  );
}
