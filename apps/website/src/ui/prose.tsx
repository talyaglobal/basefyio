import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import styles from "./prose.module.css";

export interface ProseProps extends HTMLAttributes<HTMLDivElement> {
  /** "default": 16/26, the docs body. "lg": 17/28, the marketing body. */
  size?: "default" | "lg";
  children: ReactNode;
}

/**
 * Wrapper for long text. Sets the measure (about 68 characters a line), paragraph spacing,
 * headings, lists, quotes and plain links inside it.
 */
export function Prose({ size = "default", className, children, ...rest }: ProseProps) {
  return (
    <div className={cx(styles.prose, size === "lg" && styles.lg, className)} {...rest}>
      {children}
    </div>
  );
}
