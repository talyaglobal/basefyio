import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * A full-width band of a page. Sections are separated by a hairline across the whole width,
 * never by cards, backgrounds or shadows. Vertical rhythm: 48px on small screens, 64px from
 * md up ("compact": 32 / 48).
 */
export interface SectionProps extends HTMLAttributes<HTMLElement> {
  /** Draw the hairline above the section (default). Turn off for the first section of a page. */
  rule?: boolean;
  spacing?: "default" | "compact";
  children: ReactNode;
}

const SPACING = {
  default: "py-12 md:py-16",
  compact: "py-8 md:py-12",
} as const;

export function Section({ rule = true, spacing = "default", className, children, ...rest }: SectionProps) {
  return (
    <section className={cx("w-full", rule && "border-t border-border", SPACING[spacing], className)} {...rest}>
      {children}
    </section>
  );
}
