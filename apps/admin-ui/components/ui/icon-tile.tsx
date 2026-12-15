// components/ui/icon-tile.tsx — a bare Lucide icon, no frame, and the status tile built on it
// (icon square · small label · large value). Flat fills only: the tint is the tone's subtle token.
import Link from 'next/link';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export type IconTone = 'brand' | 'gold' | 'success' | 'warning' | 'danger' | 'info' | 'neutral';

const TONE: Record<IconTone, string> = {
  brand: 'text-brand-text',
  gold: 'text-brand-text',
  success: 'text-brand-text',
  warning: 'text-warning-text',
  danger: 'text-danger-text',
  info: 'text-brand-text',
  neutral: 'text-muted-foreground',
};

const SIZE = {
  sm: 'size-4 [&_svg]:size-4',
  md: 'size-5 [&_svg]:size-5',
  lg: 'size-6 [&_svg]:size-6',
} as const;

export function IconTile({
  icon: Icon,
  tone = 'brand',
  size = 'md',
  className,
}: {
  icon: LucideIcon;
  tone?: IconTone;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center', TONE[tone], SIZE[size], className)} aria-hidden>
      <Icon />
    </span>
  );
}

/** Status tile: a small icon and label over a large value. With `href` the whole tile is a link to the place it summarises. */
export function StatusTile({
  icon: Icon,
  tone = 'brand',
  label,
  value,
  sub,
  href,
  className,
  children,
  ...rest
}: {
  icon: LucideIcon;
  tone?: IconTone;
  label: string;
  value?: React.ReactNode;
  sub?: React.ReactNode;
  href?: string;
  className?: string;
  children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-caption text-muted-foreground">
        <IconTile icon={Icon} tone={tone} size="sm" />
        <span className="truncate">{label}</span>
        {href && <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />}
      </div>
      {value !== undefined && <div className="mt-2 truncate text-title text-foreground">{value}</div>}
      {sub && <div className="mt-1 text-caption font-normal text-muted-foreground">{sub}</div>}
      {children}
    </>
  );
  const shell = 'group block min-w-0 rounded-md border bg-card p-4 shadow-soft transition-shadow duration-fast';
  if (href) {
    return (
      <Link href={href} prefetch={false} className={cn(shell, 'hover:shadow-float focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}>
        {body}
      </Link>
    );
  }
  return (
    <div className={cn(shell, className)} {...rest}>
      {body}
    </div>
  );
}

/** Section header above a group of panels: tinted icon, title, optional line and action. */
export function SectionHeader({
  icon,
  tone = 'brand',
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  tone?: IconTone;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3', className)}>
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && <IconTile icon={icon} tone={tone} size="sm" />}
        <div className="min-w-0">
          <h2 className="text-title-sm text-foreground">{title}</h2>
          {description && <p className="text-caption font-normal text-muted-foreground">{description}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}
