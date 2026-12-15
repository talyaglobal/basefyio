// components/ui/badge.tsx — status is always icon + label + tone, never color alone
import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { CircleCheck, TriangleAlert, OctagonAlert, Info, CirclePause, LoaderCircle, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-sm border px-2 text-caption font-medium [&_svg]:size-3.5',
  {
    variants: {
      variant: {
        success: 'border-border bg-background text-foreground [&_svg]:text-success-text',
        warning: 'border-border bg-background text-foreground [&_svg]:text-warning-text',
        danger: 'border-border bg-background text-foreground [&_svg]:text-danger-text',
        info: 'border-border bg-background text-foreground [&_svg]:text-info-text',
        neutral: 'border-border bg-background text-muted-foreground [&_svg]:text-muted-foreground',
        brand: 'border-border bg-background text-foreground [&_svg]:text-brand-text',
        gold: 'border-transparent bg-gold-subtle text-gold-text',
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
/** A status dot in the badge's own colour (an SVG circle, so it needs no rounded box). */
export function StatusDot({ className }: { className?: string }) {
  return (
    // Inline size: a parent's [&_svg]:size-* rule (Button, Badge) must not blow the dot up.
    <svg viewBox="0 0 6 6" style={{ width: 6, height: 6 }} className={cn('shrink-0', className)} aria-hidden>
      <circle cx="3" cy="3" r="3" fill="currentColor" />
    </svg>
  );
}

export function Badge({
  className, variant, icon, dot, href, children, ...props
}: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants> & {
  /** Makes the badge a link to the page it describes. */
  href?: string;
  icon?: LucideIcon | false;
  /** A coloured dot in place of the icon (status lists, plan and role chips). */
  dot?: boolean;
}) {
  const Icon = dot || icon === false ? null : icon ?? (variant ? ICON[variant] : undefined);
  const content = (
    <>
      {dot && <StatusDot />}
      {Icon && <Icon aria-hidden />}
      {children}
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        className={cn(badgeVariants({ variant }), 'transition-shadow hover:shadow-soft-sm hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring', className)}
        {...(props as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
      >
        {content}
      </Link>
    );
  }
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props}>
      {content}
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
