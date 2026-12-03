import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** EmptyState: icon tile · title (title-sm) · description (body, muted) · actions. Copy says what to do next. */
export function EmptyState({ icon: Icon, title, description, children, dashed, className }: { icon: LucideIcon; title: string; description?: string; children?: React.ReactNode; dashed?: boolean; className?: string }) {
  return (
    <div role="status" className={cn('flex flex-col items-center gap-3 rounded-lg bg-card px-6 py-10 text-center', dashed ? 'border border-dashed border-input' : 'border', className)}>
      <span className="flex size-11 items-center justify-center rounded-lg border bg-muted text-muted-foreground"><Icon className="size-5" aria-hidden /></span>
      <div className="flex max-w-sm flex-col gap-1"><h3 className="text-title-sm">{title}</h3>{description && <p className="text-body text-muted-foreground text-pretty">{description}</p>}</div>
      {children && <div className="flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}
