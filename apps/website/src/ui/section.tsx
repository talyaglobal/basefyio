import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/**
 * A full-width band of a page. Bands alternate between three flat grounds: plain (the page
 * ground, separated by a hairline), tint (the brand tint; in dark the raised ground, so it
 * stays apart from the navy band) and navy (the brand surface with light
 * text; every token inside is remapped by the `band-navy` class in globals.css, so headings,
 * links, tabs and borders read on it without per-component changes). Flat fills only: never a
 * gradient, glow, blur or decorative shadow. Vertical rhythm: 48px on small screens, 64px from
 * md up ("compact": 32 / 48, "spacious": 64 / 96).
 */
export type SectionTone = "plain" | "tint" | "navy";

export interface SectionProps extends HTMLAttributes<HTMLElement> {
  /** Draw the hairline above a plain section (default). Turn off for the first section of a page. Tinted and navy bands never draw it. */
  rule?: boolean;
  spacing?: "default" | "compact" | "spacious";
  tone?: SectionTone;
  children: ReactNode;
}

const TONE: Record<SectionTone, string> = {
  plain: "",
  tint: "bg-brand-subtle dark:bg-subtle",
  navy: "band-navy",
};

const SPACING = {
  default: "py-12 md:py-16",
  compact: "py-8 md:py-12",
  spacious: "py-16 md:py-24",
} as const;

export function Section({ rule = true, spacing = "default", tone = "plain", className, children, ...rest }: SectionProps) {
  return (
    <section
      className={cx("w-full", tone === "plain" && rule && "border-t border-border", TONE[tone], SPACING[spacing], className)}
      {...rest}
    >
      {children}
    </section>
  );
}
