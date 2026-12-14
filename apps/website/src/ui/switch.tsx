import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { ChoiceLabel } from "./choice-label";
import { cx } from "./cx";

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "children" | "role"> {
  label: ReactNode;
  hint?: ReactNode;
}

/**
 * An on/off setting that takes effect at once (no save step). A native checkbox with
 * role="switch", so it works without JavaScript and in forms. Off: control edge, faint thumb.
 * On: cobalt track, ground-coloured thumb. Use Checkbox when a form is submitted afterwards.
 */
export function Switch({ label, hint, className, disabled, "aria-describedby": describedBy, ...rest }: SwitchProps) {
  const hintId = useId();
  return (
    <ChoiceLabel
      label={label}
      hint={hint}
      hintId={hintId}
      disabled={disabled}
      hintIndent="switch"
      className={className}
      control={
        <span className="relative inline-flex h-4 w-7">
          <input
            type="checkbox"
            role="switch"
            disabled={disabled}
            aria-describedby={cx(hint ? hintId : undefined, describedBy) || undefined}
            className={cx(
              "peer h-4 w-7 cursor-[inherit] appearance-none rounded-[8px] border border-input bg-background transition-colors duration-fast",
              "checked:border-link checked:bg-link aria-[invalid=true]:border-danger disabled:opacity-50",
            )}
            {...rest}
          />
          <span
            aria-hidden="true"
            className={cx(
              "pointer-events-none absolute left-[3px] top-[3px] h-2.5 w-2.5 rounded-[5px] bg-faint transition-transform duration-fast",
              "peer-checked:translate-x-3 peer-checked:bg-background peer-disabled:opacity-50",
            )}
          />
        </span>
      }
    />
  );
}
