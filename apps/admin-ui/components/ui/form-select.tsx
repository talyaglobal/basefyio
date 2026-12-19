'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  defaultOptionValue,
  fromRadixValue,
  makeChangeEvent,
  parseOptions,
  toRadixValue,
  type FormSelectOption,
} from '@/lib/form-select-options';

export interface FormSelectChangeEvent {
  target: { value: string; name?: string };
  currentTarget: { value: string; name?: string };
}

export interface FormSelectProps {
  value?: string;
  defaultValue?: string;
  /** Receives an event-like object, so `(e) => set(e.target.value)` works as on a native select. */
  onChange?: (event: FormSelectChangeEvent) => void;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  id?: string;
  name?: string;
  title?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'data-tour'?: string;
  /** `<option value disabled>label</option>` and `<optgroup label>`, exactly as for a native select. */
  children?: React.ReactNode;
}

function renderOption(o: FormSelectOption, key: string) {
  return (
    <SelectItem key={key} value={toRadixValue(o.value)} disabled={o.disabled}>
      {o.label}
    </SelectItem>
  );
}

/**
 * Drop-in replacement for a native `<select>` built on the Radix Select (our own popup, keyboard
 * and screen reader support). The trigger is as wide as its content; set a width through `className`.
 */
export function FormSelect({
  value,
  defaultValue,
  onChange,
  disabled,
  required,
  className,
  id,
  name,
  title,
  children,
  ...rest
}: FormSelectProps) {
  const entries = React.useMemo(() => parseOptions(children), [children]);
  const controlled = value !== undefined;
  const initial = defaultValue ?? defaultOptionValue(entries);
  return (
    <Select
      {...(controlled ? { value: toRadixValue(value) } : { defaultValue: initial === undefined ? undefined : toRadixValue(initial) })}
      onValueChange={(v) => onChange?.(makeChangeEvent(fromRadixValue(v), name))}
      disabled={disabled}
      required={required}
      name={name}
    >
      <SelectTrigger
        id={id}
        title={title}
        aria-label={rest['aria-label']}
        aria-labelledby={rest['aria-labelledby']}
        aria-describedby={rest['aria-describedby']}
        data-tour={rest['data-tour']}
        className={cn('w-auto gap-2', className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {entries.map((e, i) =>
          e.kind === 'group' ? (
            <SelectGroup key={`g${i}`}>
              <SelectLabel>{e.label}</SelectLabel>
              {e.options.map((o, j) => renderOption(o, `g${i}o${j}`))}
            </SelectGroup>
          ) : (
            renderOption(e, `o${i}`)
          ),
        )}
      </SelectContent>
    </Select>
  );
}
