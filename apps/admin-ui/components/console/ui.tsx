'use client';

import type { ElementType, ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export type StatTone = 'default' | 'good' | 'bad' | 'warn' | 'info';

const STAT_TONE_VALUE: Record<StatTone, string> = {
  default: '',
  good: 'text-emerald-600 dark:text-emerald-400',
  bad: 'text-red-600 dark:text-red-400',
  warn: 'text-amber-600 dark:text-amber-400',
  info: 'text-sky-600 dark:text-sky-400',
};

/** The one stat tile: a neutral card whose value takes the tone colour. `compact` is the dense strip used on admin tabs. */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'default',
  compact,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ElementType;
  tone?: StatTone;
  compact?: boolean;
}) {
  return (
    <div className={cn('h-full rounded-lg border bg-card', compact ? 'px-3 py-2' : 'p-4')}>
      <div
        className={cn(
          'flex items-center justify-between font-medium uppercase tracking-wide text-muted-foreground',
          compact ? 'text-[10px]' : 'text-xs',
        )}
      >
        <span>{label}</span>
        {Icon && <Icon className="h-3.5 w-3.5" />}
      </div>
      <div className={cn('font-semibold tabular-nums', compact ? 'mt-0.5 text-lg' : 'mt-2 text-2xl', STAT_TONE_VALUE[tone])}>
        {value}
      </div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function Panel({
  title,
  description,
  actions,
  children,
  className,
  flush,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Let a table run to the panel's edges. */
  flush?: boolean;
}) {
  return (
    <section className={cn('min-w-0 rounded-lg border bg-card', className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
          <div>
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      <div className={flush ? 'overflow-x-auto' : 'p-4'}>{children}</div>
    </section>
  );
}

const STATUS_STYLES: Record<string, string> = {
  ACTIVE: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  PAUSED: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
  DEACTIVATED: 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-400',
  DELETED: 'bg-red-500/10 text-red-700 dark:text-red-400',
  PAST_DUE: 'bg-red-500/10 text-red-700 dark:text-red-400',
  CANCELED: 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-400',
  TRIALING: 'bg-sky-500/10 text-sky-700 dark:text-sky-400',
};

/** The statuses with a name in the catalog. PAUSED is the internal name of a project's deactivated state. */
const STATUS_KEYS = {
  ACTIVE: 'active',
  PAUSED: 'deactivated',
  DEACTIVATED: 'deactivated',
  DELETED: 'deleted',
  PAST_DUE: 'pastDue',
  CANCELED: 'canceled',
  TRIALING: 'trialing',
} as const;

export function StatusBadge({ status }: { status: string }) {
  const t = useTranslations('consoleShell.status');
  const key = Object.hasOwn(STATUS_KEYS, status) ? STATUS_KEYS[status as keyof typeof STATUS_KEYS] : null;
  return (
    <span
      className={cn(
        'inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium',
        STATUS_STYLES[status] ?? 'bg-muted text-muted-foreground',
      )}
    >
      {key ? t(key) : status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ')}
    </span>
  );
}

export function Spinner() {
  return (
    <div className="flex justify-center py-20">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted border-t-foreground" />
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const t = useTranslations('consoleShell');
  return (
    <div className="rounded-lg border border-dashed px-6 py-12 text-center">
      <p className="text-sm text-muted-foreground">{message}</p>
      {onRetry && (
        <button onClick={onRetry} className="mt-3 text-sm font-medium text-primary hover:underline">
          {t('tryAgain')}
        </button>
      )}
    </div>
  );
}

/** A refresh failed while older figures are on screen: they stay, and are marked as old. */
export function RefreshFailed({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  const t = useTranslations('consoleShell');
  if (!message) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning-border bg-warning-subtle px-4 py-2 text-sm text-warning-text">
      <span>{t('refreshFailed', { message })}</span>
      <Button variant="link" onClick={onRetry} className="font-medium text-warning-text underline">
        {t('tryAgain')}
      </Button>
    </div>
  );
}

/** A thin horizontal meter; `value` is 0..1. */
export function Meter({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-muted', className)}>
      <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
    </div>
  );
}

export const th = 'px-3 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-muted-foreground';
export const thRight = `${th} text-right`;
export const td = 'px-3 py-2 align-middle';
export const tdRight = `${td} text-right tabular-nums`;
