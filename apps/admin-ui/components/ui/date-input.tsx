'use client';
import * as React from 'react';
import { CalendarDays } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { formatDateInputValue, uiLocale } from '@/lib/format';

export interface DateInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Visible when no date is picked. */
  placeholder?: string;
  'aria-label'?: string;
  id?: string;
  /** Earliest pickable date, `YYYY-MM-DD`. */
  min?: string;
  className?: string;
}

/**
 * A date field that always reads "Dec 19, 2026", in the language of the interface, instead of the browser's own "dd.mm.yyyy" mask.
 * The native date input sits invisibly over the text, so the picker, keyboard entry and form value stay native.
 */
export function DateInput({ value, onChange, placeholder, className, ...rest }: DateInputProps) {
  const ref = React.useRef<HTMLInputElement>(null);
  const t = useTranslations('common.ui');
  const label = formatDateInputValue(value);
  return (
    <div
      className={cn(
        'relative inline-flex h-control min-w-[8.5rem] items-center gap-2 rounded-sm border border-input bg-background px-3 text-body-sm shadow-soft-sm focus-within:ring-2 focus-within:ring-ring',
        className,
      )}
    >
      <CalendarDays className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className={label ? 'text-foreground' : 'text-muted-foreground'}>{label || (placeholder ?? t('selectDate'))}</span>
      <input
        ref={ref}
        type="date"
        lang={uiLocale()}
        value={value}
        id={rest.id}
        min={rest.min}
        aria-label={rest['aria-label']}
        onChange={(e) => onChange(e.target.value)}
        onClick={() => {
          try {
            ref.current?.showPicker?.();
          } catch {
            /* the browser may refuse without a user gesture; the native control still works */
          }
        }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </div>
  );
}
