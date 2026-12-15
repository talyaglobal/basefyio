// components/ui/status-badge.tsx — a two-part status chip: "label | value". The tone colours the left icon only,
// so the state is never colour alone (the icon shape and the words carry it too).
import * as React from 'react';
import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

const TONE = {
  success: 'text-success-text',
  warning: 'text-warning-text',
  danger: 'text-danger-text',
  neutral: 'text-muted-foreground',
} as const;

type Props = {
  tone?: keyof typeof TONE;
  icon?: LucideIcon;
  label: string;
  value: string;
  /** Makes the whole chip a link to the page it describes. */
  href?: string;
  title?: string;
  className?: string;
};

export function StatusBadge({ tone = 'neutral', icon: Icon, label, value, href, title, className }: Props) {
  const classes = cn(
    'inline-flex h-6 shrink-0 items-center gap-2 whitespace-nowrap rounded-sm border bg-background px-2 text-caption',
    href && 'transition-colors duration-fast hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    className,
  );
  const body = (
    <>
      <span className="inline-flex items-center gap-1 font-medium text-foreground">
        {Icon && <Icon aria-hidden className={cn('size-3 shrink-0', TONE[tone])} />}
        {label}
      </span>
      <span aria-hidden className="h-3 w-px bg-border" />
      <span className="text-muted-foreground">{value}</span>
    </>
  );
  return href ? (
    <Link href={href} prefetch={false} title={title} className={classes}>{body}</Link>
  ) : (
    <span title={title} className={classes}>{body}</span>
  );
}
