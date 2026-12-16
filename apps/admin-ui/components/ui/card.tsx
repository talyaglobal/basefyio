import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * Card, Material 3 style on our tokens (radius stays the 10px card token, rounded-md):
 *  - outlined (default): hairline border on the card ground, no resting shadow;
 *  - filled: the highest surface container, no border line;
 *  - tonal: the low surface container (a quiet group inside a page).
 * `interactive` = the whole card is a link target: state layer on hover and press (no lift), a
 * focus ring when a control inside has keyboard focus. `elevated` keeps a stronger border.
 */
export type CardVariant = 'outlined' | 'filled' | 'tonal';

const CARD_VARIANT: Record<CardVariant, string> = {
  // !shadow-none: packages/ui base.css lifts every `.border.bg-card` with the soft shadow; M3 cards rest flat.
  outlined: 'border bg-card text-card-foreground !shadow-none',
  filled: 'border border-transparent bg-md-surface-container-highest text-md-on-surface',
  tonal: 'border border-transparent bg-md-surface-container-low text-md-on-surface',
};

export const Card = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { interactive?: boolean; elevated?: boolean; variant?: CardVariant }>(
  ({ className, interactive, elevated, variant = 'outlined', ...p }, ref) => (
    <div ref={ref} className={cn('rounded-md', CARD_VARIANT[variant], elevated && 'border-border-strong',
      interactive && 'md-state transition-colors duration-fast hover:border-border-strong focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 ring-offset-background', className)} {...p} />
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
