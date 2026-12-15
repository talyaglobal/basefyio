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
        className={cn(badgeVariants({ variant }), 'md-state focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', className)}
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

/**
 * Material count badge: a small pill in the error role with a number (or a 6px dot when `count` is omitted),
 * placed on an icon button or a navigation item. One of the few full-pill shapes (owner decision:
 * switch, badge dot, progress and avatar only). The number is also given to screen readers via
 * `label` (for example "3 unread"); the badge itself is decorative.
 */
export function CountBadge({ count, max = 99, label, className }: { count?: number; max?: number; label?: string; className?: string }) {
  if (count === undefined) {
    return (
      <span
        className={cn('inline-block size-1.5 shrink-0 rounded-full bg-md-error', className)} // design-lint-disable-line rounded-full -- M3 badge dot (owner: pills only for switch, badge dot, progress, avatar)
        role={label ? 'status' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      />
    );
  }
  const text = count > max ? `${max}+` : String(count);
  return (
    <span
      className={cn('inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-md-error px-1 text-caption leading-none text-md-on-error tabular-nums', className)} // design-lint-disable-line rounded-full -- M3 count badge (owner: pills only for switch, badge dot, progress, avatar)
      aria-label={label}
    >
      {text}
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
