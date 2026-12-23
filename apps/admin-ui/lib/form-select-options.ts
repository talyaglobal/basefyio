import * as React from 'react';

/**
 * Pure helpers behind components/ui/form-select.tsx: they turn the children of a native-style
 * `<select>` (`<option>`, `<optgroup>`) into plain data for the Radix Select.
 */

/** Radix forbids an empty-string item value, so '' travels as this sentinel. */
export const EMPTY_VALUE_SENTINEL = '__bf_empty__';

export function toRadixValue(value: string): string {
  return value === '' ? EMPTY_VALUE_SENTINEL : value;
}

export function fromRadixValue(value: string): string {
  return value === EMPTY_VALUE_SENTINEL ? '' : value;
}

export interface FormSelectOption {
  kind: 'option';
  /** The value as the caller sees it ('' allowed). */
  value: string;
  label: React.ReactNode;
  disabled: boolean;
}

export interface FormSelectGroup {
  kind: 'group';
  label: string;
  options: FormSelectOption[];
}

export type FormSelectEntry = FormSelectOption | FormSelectGroup;

function textOf(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (React.isValidElement(node)) return textOf((node.props as { children?: React.ReactNode }).children);
  return '';
}

function flatten(children: React.ReactNode): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  React.Children.forEach(children, (child) => {
    if (React.isValidElement(child) && child.type === React.Fragment) {
      out.push(...flatten((child.props as { children?: React.ReactNode }).children));
    } else {
      out.push(child);
    }
  });
  return out;
}

function parseOption(el: React.ReactElement<Record<string, unknown>>): FormSelectOption {
  const label = el.props.children as React.ReactNode;
  const raw = el.props.value;
  // A native <option> without a value attribute submits its text.
  const value = raw == null ? textOf(label) : String(raw);
  return { kind: 'option', value, label, disabled: Boolean(el.props.disabled) };
}

/** Reads `<option>`, `<optgroup>` and fragments (also arrays from `.map`); anything else is ignored. */
export function parseOptions(children: React.ReactNode): FormSelectEntry[] {
  const entries: FormSelectEntry[] = [];
  for (const child of flatten(children)) {
    if (!React.isValidElement(child)) continue;
    const el = child as React.ReactElement<Record<string, unknown>>;
    if (el.type === 'option') {
      entries.push(parseOption(el));
    } else if (el.type === 'optgroup') {
      const options = flatten(el.props.children as React.ReactNode)
        .filter((c): c is React.ReactElement<Record<string, unknown>> => React.isValidElement(c) && c.type === 'option')
        .map(parseOption);
      const group: FormSelectGroup = { kind: 'group', label: String(el.props.label ?? ''), options };
      entries.push(group);
    }
  }
  return entries;
}

/** Every option in document order, groups unfolded. */
export function flatOptions(entries: FormSelectEntry[]): FormSelectOption[] {
  return entries.flatMap((e) => (e.kind === 'group' ? e.options : [e]));
}

/** What a native select shows when nothing was chosen: its first enabled option. */
export function defaultOptionValue(entries: FormSelectEntry[]): string | undefined {
  const all = flatOptions(entries);
  return (all.find((o) => !o.disabled) ?? all[0])?.value;
}

/** The event-like object handed to `onChange`, so `(e) => set(e.target.value)` keeps working. */
export function makeChangeEvent(value: string, name?: string): { target: { value: string; name?: string }; currentTarget: { value: string; name?: string } } {
  const target = { value, name };
  return { target, currentTarget: target };
}
