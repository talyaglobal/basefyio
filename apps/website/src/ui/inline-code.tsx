import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export interface InlineCodeProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
}

/**
 * Code inside a sentence: a path, a key, a command, an identifier. Mono at 0.96em with ligatures
 * off (base.css), on the component ground. For a value the reader replaces, wrap it in
 * <var> or pass className="italic": replaceable values are mono italic.
 */
export function InlineCode({ className, children, ...rest }: InlineCodeProps) {
  return (
    <code
      className={cx("rounded-[4px] bg-muted px-[0.3em] py-[0.1em] text-foreground [overflow-wrap:anywhere]", className)}
      {...rest}
    >
      {children}
    </code>
  );
}
