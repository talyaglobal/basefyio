// components/ui/chip.tsx — Material 3 chips on our tokens. 32px tall, 8px corners like every
// control (chips are not pills), 3:1 outline, state layer and pointer ripple.
//  assist     = a shortcut action ("Open docs"); optional leading icon in cobalt.
//  filter     = toggles a filter; `selected` fills it with the secondary container, adds a check
//               and sets aria-pressed (the accessible name stays the label).
//  suggestion = a proposed value ("Use last 7 days").
//  input      = a value the user entered, with a remove button named "Remove <label>".
import * as React from 'react';
import { Check, X, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

export type ChipVariant = 'assist' | 'filter' | 'suggestion' | 'input';

const BASE =
  'inline-flex h-control items-center gap-1.5 whitespace-nowrap rounded-sm border text-body-sm font-medium transition-[color,background-color,border-color] duration-fast ease-md-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0';

export function chipClass({ variant = 'assist', selected = false }: { variant?: ChipVariant; selected?: boolean } = {}) {
  return cn(
    BASE,
    variant === 'filter' && selected
      ? 'border-transparent bg-md-secondary-container text-md-on-secondary-container'
      : 'border-md-outline bg-transparent',
    variant === 'assist' && 'text-md-on-surface [&_svg]:text-brand-text',
    variant === 'suggestion' && 'text-md-on-surface-variant',
    variant === 'filter' && !selected && 'text-md-on-surface-variant',
    variant === 'input' && 'text-md-on-surface-variant',
  );
}

export interface ChipProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  variant?: Exclude<ChipVariant, 'input'>;
  /** Filter chips only: the filter is on (aria-pressed). */
  selected?: boolean;
  icon?: LucideIcon;
  children: React.ReactNode;
}

/** Assist, filter and suggestion chips are buttons. */
export const Chip = React.forwardRef<HTMLButtonElement, ChipProps>(
  ({ variant = 'assist', selected, icon: Icon, className, children, type = 'button', ...props }, ref) => {
    const filter = variant === 'filter';
    const showCheck = filter && selected;
    return (
      <button
        ref={ref}
        type={type}
        aria-pressed={filter ? Boolean(selected) : undefined}
        className={cn('md-state', chipClass({ variant, selected }), showCheck || Icon ? 'pl-2 pr-3' : 'px-3', className)}
        {...props}
      >
        {showCheck ? <Check aria-hidden /> : Icon ? <Icon aria-hidden /> : null}
        {children}
      </button>
    );
  },
);
Chip.displayName = 'Chip';

export interface InputChipProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** The value shown; also names the remove button ("Remove <label>"). */
  label: string;
  onRemove?: () => void;
  icon?: LucideIcon;
  disabled?: boolean;
}

/** An entered value with a remove button. Only the remove button is interactive. */
export function InputChip({ label, onRemove, icon: Icon, disabled, className, ...props }: InputChipProps) {
  const t = useTranslations('common.ui');
  return (
    <span className={cn(chipClass({ variant: 'input' }), Icon ? 'pl-2' : 'pl-3', onRemove ? 'pr-1' : 'pr-3', disabled && 'opacity-50', className)} {...props}>
      {Icon && <Icon aria-hidden />}
      <span className="truncate">{label}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          aria-label={t('remove', { label })}
          className="md-state inline-flex h-control-xs w-control-xs items-center justify-center rounded-xs text-md-on-surface-variant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none [&_svg]:size-3.5"
        >
          <X aria-hidden />
        </button>
      )}
    </span>
  );
}
