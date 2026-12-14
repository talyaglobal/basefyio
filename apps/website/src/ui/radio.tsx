import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { ChoiceLabel } from "./choice-label";
import { cx } from "./cx";

export interface RadioProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children"> {
  /** Radios of one choice share a name; wrap them in Fieldset for the question. */
  name: string;
  value: string;
  label: ReactNode;
  hint?: ReactNode;
}

/**
 * A native radio, 16px circle. Checked: a cobalt edge and a cobalt dot. Arrow keys move
 * between the radios of a group, as the browser does it.
 */
export function Radio({ label, hint, className, disabled, "aria-describedby": describedBy, ...rest }: RadioProps) {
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
            type="radio"
            disabled={disabled}
            aria-describedby={cx(hint ? hintId : undefined, describedBy) || undefined}
            className={cx(
              "peer h-4 w-4 cursor-[inherit] appearance-none rounded-[8px] border border-input bg-background transition-colors duration-fast",
              "checked:border-link aria-[invalid=true]:border-danger disabled:opacity-50",
            )}
            {...rest}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-1 top-1 hidden h-2 w-2 rounded-[4px] bg-link peer-checked:block peer-disabled:opacity-50"
          />
        </span>
      }
    />
  );
}
