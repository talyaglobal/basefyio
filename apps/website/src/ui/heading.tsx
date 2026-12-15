import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * Named sizes from the type scale. The two site sizes step down one size below md so a 390px
 * screen does not break every other word.
 */
export type HeadingSize =
  | "display"
  | "section"
  | "site-h1"
  | "site-h2"
  | "doc-h1"
  | "doc-h2"
  | "doc-h3"
  | "title"
  | "title-sm";

const SIZE: Record<HeadingSize, string> = {
  // Marketing v3: the hero h1 (40/44 below md, 48/52 from md, 64/68 from lg) and section h2s (28/34, 36/42 from md).
  display: "text-display-sm md:text-site-h1 lg:text-display",
  section: "text-site-h2 md:text-site-h2-lg",
  "site-h1": "text-doc-h1 md:text-site-h1",
  "site-h2": "text-doc-h2 md:text-site-h2",
  "doc-h1": "text-doc-h1",
  "doc-h2": "text-doc-h2",
  "doc-h3": "text-doc-h3",
  title: "text-title",
  "title-sm": "text-title-sm",
};

export interface HeadingProps extends HTMLAttributes<HTMLHeadingElement> {
  /** The document outline level (h1 to h6). */
  level: HeadingLevel;
  /** The visual size, chosen separately from the level. */
  size: HeadingSize;
  children: ReactNode;
}

/** A heading in ink, weight 600, sentence case. Never cobalt, never uppercase. */
export function Heading({ level, size, className, children, ...rest }: HeadingProps) {
  const Tag = `h${level}` as const;
  return (
    <Tag className={cx("font-semibold text-foreground text-balance", SIZE[size], className)} {...rest}>
      {children}
    </Tag>
  );
}
