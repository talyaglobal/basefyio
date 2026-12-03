import * as React from 'react';
import { cn } from '@/lib/utils';

/** Card: 12px radius, border, p-5. `interactive` = whole card is a link target (hover border + shadow-md, no lift). */
export const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { interactive?: boolean; elevated?: boolean }>(
  ({ className, interactive, elevated, ...p }, ref) => (
    <div ref={ref} className={cn('rounded-lg border bg-card text-card-foreground', elevated && 'shadow-sm',
      interactive && 'transition-[border-color,box-shadow] hover:border-foreground/25 hover:shadow-md focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ring-offset-background', className)} {...p} />
  ));
Card.displayName = 'Card';

export const CardHeader = ({ className, action, title, description, ...p }: React.HTMLAttributes<HTMLDivElement> & { title?: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode }) => (
  <div className={cn('flex items-start justify-between gap-3 border-b px-5 py-3.5', className)} {...p}>
    <div className="min-w-0">
      {title && <h3 className="text-title-sm">{title}</h3>}
      {description && <p className="text-body-sm text-muted-foreground">{description}</p>}
      {p.children}
    </div>
    {action}
  </div>
);
export const CardContent = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => <div className={cn('p-5', className)} {...p} />;
export const CardFooter = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex items-center justify-end gap-2 rounded-b-lg border-t bg-muted/50 px-5 py-3', className)} {...p} />
);
