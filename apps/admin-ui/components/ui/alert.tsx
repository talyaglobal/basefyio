import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { CircleCheck, TriangleAlert, OctagonAlert, Info, CirclePause, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Inline Alert / Callout — persistent page state. Never use a toast for this. */
const alertVariants = cva('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3.5 py-2.5 shadow-soft-sm', {
  variants: { variant: {
    success: 'border-success-border bg-success-subtle text-success-text',
    warning: 'border-warning-border bg-warning-subtle text-warning-text',
    danger: 'border-danger-border bg-danger-subtle text-danger-text',
    info: 'border-info-border bg-info-subtle text-info-text',
    neutral: 'border-neutral-border bg-neutral-subtle text-neutral-text',
  } },
  defaultVariants: { variant: 'info' },
});
const TITLE: Record<string, string> = { success: 'text-success-text', warning: 'text-warning-text', danger: 'text-danger-text', info: 'text-info-text', neutral: 'text-neutral-text' };
const ICON: Record<string, LucideIcon> = { success: CircleCheck, warning: TriangleAlert, danger: OctagonAlert, info: Info, neutral: CirclePause };

export function Alert({ variant = 'info', title, children, action, className }: VariantProps<typeof alertVariants> & { title: React.ReactNode; children?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  const Icon = ICON[variant ?? 'info'];
  const urgent = variant === 'danger' || variant === 'warning';
  return (
    <div role={urgent ? 'alert' : 'status'} className={cn(alertVariants({ variant }), className)}>
      <Icon className="size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-[1_1_320px] text-body-sm text-foreground">
        <b className={cn('font-semibold', TITLE[variant ?? 'info'])}>{title}</b> {children}
      </div>
      {action}
    </div>
  );
}
