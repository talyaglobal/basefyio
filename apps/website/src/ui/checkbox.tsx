import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { ChoiceLabel } from "./choice-label";
import { cx } from "./cx";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children"> {
  label: ReactNode;
  hint?: ReactNode;
}

/**
 * A native checkbox, 16px, 4px radius. Unchecked: the control edge on the ground. Checked:
 * cobalt fill with a ground-coloured tick. Error: aria-invalid turns the edge to danger.
 */
export function Checkbox({ label, hint, className, disabled, "aria-describedby": describedBy, ...rest }: CheckboxProps) {
  const hintId = useId();
  return (
    <ChoiceLabel
      label={label}
      hint={hint}
      hintId={hintId}
      disabled={disabled}
      className={className}
      control={
        <span className="relative inline-flex h-4 w-4">
          <input
            type="checkbox"
            disabled={disabled}
            aria-describedby={cx(hint ? hintId : undefined, describedBy) || undefined}
            className={cx(
              "peer h-4 w-4 cursor-[inherit] appearance-none rounded-[4px] border border-input bg-background transition-colors duration-fast",
              "checked:border-link checked:bg-link aria-[invalid=true]:border-danger disabled:opacity-50",
            )}
            {...rest}
          />
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className="pointer-events-none absolute inset-0 hidden h-4 w-4 text-background peer-checked:block"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 8.5l2.5 2.5L12 5.5" />
          </svg>
        </span>
      }
    />
  );
}
