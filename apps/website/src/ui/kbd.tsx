import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
}

/** A key the reader presses. One key per Kbd: write <Kbd>Ctrl</Kbd> + <Kbd>K</Kbd>. */
export function Kbd({ className, children, ...rest }: KbdProps) {
  return (
    <kbd
      className={cx(
        "inline-flex min-w-[1.6em] items-center justify-center rounded-[4px] border border-border-strong bg-subtle px-[0.35em] leading-[1.4] text-foreground",
        className,
      )}
      {...rest}
    >
      {children}
    </kbd>
  );
}
