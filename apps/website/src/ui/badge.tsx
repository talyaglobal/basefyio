import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import pill from "./pill.module.css";

/**
 * No "info" tone: blue means interactive, and neutral already says "for your information".
 * brand: a release stage or a product label ("Beta", "New"). gold: the one live thing of a view
 * ("Hiring"); never a warning.
 */
export type BadgeTone = "success" | "warning" | "danger" | "neutral" | "brand" | "gold";

/** "tag" (default): 4px corners, for table cells. "pill": round ends, for labels beside a name or in a menu. */
export type BadgeShape = "tag" | "pill";

const TONE: Record<BadgeTone, string> = {
  success: "border-success-border bg-success-subtle text-success-text",
  warning: "border-warning-border bg-warning-subtle text-warning-text",
  danger: "border-danger-border bg-danger-subtle text-danger-text",
  neutral: "border-neutral-border bg-neutral-subtle text-neutral-text",
  brand: "border-brand-border bg-brand-subtle text-brand-text",
  gold: "border-gold-border bg-gold-subtle text-gold-text",
};

const SHAPE: Record<BadgeShape, string> = {
  tag: "rounded-[4px] px-1.5",
  pill: cx(pill.pill, "px-2"),
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  shape?: BadgeShape;
  children: ReactNode;
}

/**
 * A short state word in a table cell or beside a name: "Active", "Failed", "Paused".
 * Tinted fill, decorative edge, 4px radius, 12/16 at weight 500. The word carries the meaning;
 * the colour only repeats it.
 */
export function Badge({ tone = "neutral", shape = "tag", className, children, ...rest }: BadgeProps) {
  return (
    <span
      className={cx(
        "inline-flex h-5 items-center whitespace-nowrap border align-middle text-caption",
        SHAPE[shape],
        TONE[tone],
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}
