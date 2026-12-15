import * as React from 'react';
import { cn } from '@/lib/utils';

/** Card: soft rounded corners, a light border and a soft shadow, p-5. `interactive` = whole card is a link target (hover border, no lift). */
export const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { interactive?: boolean; elevated?: boolean }>(
  ({ className, interactive, elevated, ...p }, ref) => (
    <div ref={ref} className={cn('rounded-md border bg-card text-card-foreground shadow-soft', elevated && 'border-border-strong',
      interactive && 'transition-colors duration-fast hover:border-border-strong hover:bg-subtle focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ring-offset-background', className)} {...p} />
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
  <div className={cn('flex items-center justify-end gap-2 rounded-b-md border-t bg-subtle px-5 py-3', className)} {...p} />
);
