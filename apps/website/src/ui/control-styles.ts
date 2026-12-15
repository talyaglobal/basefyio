import { cx } from "./cx";

/** Control heights: sm 28px, md 32px (default), lg 40px. */
export type ControlSize = "sm" | "md" | "lg";

export const CONTROL_HEIGHT: Record<ControlSize, string> = {
  sm: "h-control-sm",
  md: "h-control",
  lg: "h-control-lg",
};

/**
 * The edge, ground, text and states every text-like control shares. The only edge is --input
 * (at least 3:1 against the ground); focus is the cobalt ring from base.css; an error turns the
 * edge to danger through aria-invalid. 16px text below sm so iOS does not zoom on focus.
 */
export function controlClass(className?: string): string {
  return cx(
    "w-full rounded-[10px] border border-input bg-background px-3 shadow-soft-sm text-prose text-foreground sm:text-body",
    "placeholder:text-faint transition-colors duration-fast",
    "disabled:cursor-not-allowed disabled:border-border-strong disabled:bg-muted disabled:text-muted-foreground",
    "aria-[invalid=true]:border-danger",
    className,
  );
}
