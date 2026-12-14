import { ChevronDown } from "lucide-react";
import type { SelectHTMLAttributes } from "react";
import { CONTROL_HEIGHT, controlClass, type ControlSize } from "./control-styles";
import { cx } from "./cx";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size" | "children"> {
  options: SelectOption[];
  /** sm 28px, md 32px (default), lg 40px. */
  size?: ControlSize;
  /** A first, empty option ("Choose a region"). Its value is the empty string. */
  placeholder?: string;
}

/**
 * The native select, styled: the browser's own menu, keyboard handling and mobile picker.
 * The chevron is drawn over the control and ignores the pointer.
 */
export function Select({ options, size = "md", placeholder, className, ...rest }: SelectProps) {
  return (
    <span className={cx("relative block", className)}>
      <select className={controlClass(cx(CONTROL_HEIGHT[size], "appearance-none pr-8"))} {...rest}>
        {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        size={16}
        strokeWidth={1.5}
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-faint"
      />
    </span>
  );
}
