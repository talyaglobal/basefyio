import type { ReactNode } from "react";
import { cx } from "./cx";

export interface ChoiceLabelProps {
  control: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  hintId?: string;
  disabled?: boolean;
  /** Indent of the hint so it lines up with the label text: the control width plus the 8px gap. */
  hintIndent?: "checkbox" | "switch";
  className?: string;
}

const INDENT = { checkbox: "pl-6", switch: "pl-9" } as const;

/**
 * Shared layout of Checkbox, Radio and Switch: the control on the first line of a 14/20 label,
 * an optional hint under the label. The control and its label are the click target. The hint
 * sits outside the <label> so it is not read as part of the name; the control points at it
 * with aria-describedby instead.
 */
export function ChoiceLabel({ control, label, hint, hintId, disabled, hintIndent = "checkbox", className }: ChoiceLabelProps) {
  return (
    <div className={cx("flex w-fit flex-col", className)}>
      <label
        className={cx(
          "flex items-start gap-2 text-body",
          disabled ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer text-foreground",
        )}
      >
        <span className="flex h-5 shrink-0 items-center">{control}</span>
        <span>{label}</span>
      </label>
      {hint ? (
        <span id={hintId} className={cx("text-body-sm text-muted-foreground", INDENT[hintIndent])}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}
