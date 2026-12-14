import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/** No "info" tone: blue means interactive, and neutral already says "for your information". */
export type BadgeTone = "success" | "warning" | "danger" | "neutral";

const TONE: Record<BadgeTone, string> = {
  success: "border-success-border bg-success-subtle text-success-text",
  warning: "border-warning-border bg-warning-subtle text-warning-text",
  danger: "border-danger-border bg-danger-subtle text-danger-text",
  neutral: "border-neutral-border bg-neutral-subtle text-neutral-text",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  children: ReactNode;
}

/**
 * A short state word in a table cell or beside a name: "Active", "Failed", "Paused".
 * Tinted fill, decorative edge, 4px radius, 12/16 at weight 500. The word carries the meaning;
 * the colour only repeats it.
 */
export function Badge({ tone = "neutral", className, children, ...rest }: BadgeProps) {
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center whitespace-nowrap rounded-[4px] border px-1.5 align-middle text-caption",
        TONE[tone],
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}
