// components/ui/icon-tile.tsx — a bare Lucide icon, no frame, and the status tile built on it
// (icon square · small label · large value). Flat fills only: the tint is the tone's subtle token.
import type { LucideIcon } from 'lucide-react';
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

/** Status tile: tinted icon square, a small label, a large value, an optional line under it. */
export function StatusTile({
  icon,
  tone = 'brand',
  label,
  value,
  sub,
  className,
  children,
  ...rest
}: {
  icon: LucideIcon;
  tone?: IconTone;
  label: string;
  value?: React.ReactNode;
  sub?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>) {
  return (
    <div className={cn('flex min-w-0 items-start gap-3.5 rounded-md border bg-card p-4', className)} {...rest}>
      <IconTile icon={icon} tone={tone} size="lg" />
      <div className="min-w-0 flex-1">
        <p className="text-caption text-muted-foreground">{label}</p>
        {value !== undefined && <div className="mt-0.5 truncate text-title-sm text-foreground">{value}</div>}
        {sub && <div className="mt-0.5 text-caption font-normal text-muted-foreground">{sub}</div>}
        {children}
      </div>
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
