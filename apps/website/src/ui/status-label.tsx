import type { HTMLAttributes } from "react";
import { cx } from "./cx";

/**
 * How available a documented feature is.
 * - preview:    works, but its interface may still change.
 * - opt-in:     off until a project turns it on.
 * - plan-bound: available only on the plans named in `plans`.
 */
export type StatusKind = "preview" | "opt-in" | "plan-bound";

const LABEL: Record<StatusKind, string> = {
  preview: "Preview",
  "opt-in": "Opt-in",
  "plan-bound": "Plan-bound",
};

const TONE: Record<StatusKind, string> = {
  preview: "border-warning-border text-warning-text",
  "opt-in": "border-border-strong text-muted-foreground",
  "plan-bound": "border-border-strong text-muted-foreground",
};

interface StatusLabelBase extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  kind: StatusKind;
}

export type StatusLabelProps =
  | (StatusLabelBase & { kind: "preview" | "opt-in"; plans?: undefined })
  | (StatusLabelBase & { kind: "plan-bound"; /** e.g. "Pro and Enterprise". */ plans: string });

/**
 * A label beside a docs heading or in a reference table. Outline only (no fill), so it reads
 * as a note about the thing rather than a state of it, unlike Badge.
 */
export function StatusLabel({ kind, plans, className, ...rest }: StatusLabelProps) {
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center whitespace-nowrap rounded-[4px] border px-1.5 align-middle text-caption",
        TONE[kind],
        className,
      )}
      {...rest}
    >
      {LABEL[kind]}
      {kind === "plan-bound" && plans ? <span className="font-normal">: {plans}</span> : null}
    </span>
  );
}
