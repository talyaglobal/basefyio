// components/ui/badge.tsx — status is always icon + label + tone, never color alone
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { CircleCheck, TriangleAlert, OctagonAlert, Info, CirclePause, LoaderCircle, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-sm border px-2 text-caption [&_svg]:size-3',
  {
    variants: {
      variant: {
        success: 'border-success-border bg-success-subtle text-success-text',
        warning: 'border-warning-border bg-warning-subtle text-warning-text',
        danger: 'border-danger-border bg-danger-subtle text-danger-text',
        info: 'border-info-border bg-info-subtle text-info-text',
        neutral: 'border-neutral-border bg-neutral-subtle text-neutral-text',
        default: 'border-transparent bg-primary text-primary-foreground',
        destructive: 'border-transparent bg-danger text-danger-foreground',
        outline: 'border-border text-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
      },
    },
    defaultVariants: { variant: 'neutral' },
  },
);

const ICON: Record<string, LucideIcon> = { success: CircleCheck, warning: TriangleAlert, danger: OctagonAlert, info: Info, neutral: CirclePause };

export { badgeVariants };
export function Badge({
  className, variant, icon, children, ...props
}: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants> & { icon?: LucideIcon | false }) {
  const Icon = icon === false ? null : icon ?? (variant ? ICON[variant] : undefined);
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props}>
      {Icon && <Icon aria-hidden />}
      {children}
    </span>
  );
}

/** Project status → badge props. Replaces .status-* utility classes. */
export const PROJECT_STATUS = {
  ACTIVE: { variant: 'success', label: 'Healthy', icon: CircleCheck },
  PAUSED: { variant: 'neutral', label: 'Paused', icon: CirclePause },
  PROVISIONING: { variant: 'info', label: 'Provisioning', icon: LoaderCircle },
  ERROR: { variant: 'danger', label: 'Error', icon: OctagonAlert },
} as const;
