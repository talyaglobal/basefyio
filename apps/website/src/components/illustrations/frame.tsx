import type { ReactNode } from "react";
import { cx } from "@/ui/cx";

/*
 * Line-art illustrations of the platform's concepts: decorative explainers, never product UI and
 * never data. Drawn on a 240 x 160 grid with 1.5px strokes that stay 1.5px at any size
 * (non-scaling stroke). Colours come only from tokens, so they follow the theme and the navy band:
 *   INK    navy ink outline        BRAND  cobalt outline
 *   PAPER  page-ground body        TINT   brand tint body
 *   GOLD   small gold accent       DOT    solid ink point
 * Flat fills only: no gradient, glow, blur or shadow.
 */
export const INK = "stroke-foreground";
export const BRAND = "stroke-primary";
export const PAPER = "fill-background";
export const TINT = "fill-brand-subtle-strong";
export const GOLD = "fill-gold";
export const BRAND_FILL = "fill-primary";
export const DOT = "fill-foreground";

export interface IllustrationProps {
  className?: string;
}

/** The shared <svg>: hidden from assistive technology (the card's text says the same thing). */
export function Art({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 240 160"
      fill="none"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cx("block h-auto w-full [&_*]:[vector-effect:non-scaling-stroke]", className)}
    >
      {children}
    </svg>
  );
}
