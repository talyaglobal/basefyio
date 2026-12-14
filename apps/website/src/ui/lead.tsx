import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export interface LeadProps extends HTMLAttributes<HTMLParagraphElement> {
  children: ReactNode;
}

/** The one-sentence definition under a page title: 19/30 (17/28 below md), secondary text. */
export function Lead({ className, children, ...rest }: LeadProps) {
  return (
    <p className={cx("max-w-[42rem] text-prose-lg text-muted-foreground md:text-lead", className)} {...rest}>
      {children}
    </p>
  );
}
