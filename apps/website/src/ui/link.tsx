import NextLink from "next/link";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

/** Shared look of every text link: cobalt, always underlined, thicker underline on hover. */
export const linkClass =
  "text-link underline decoration-1 underline-offset-[3px] hover:decoration-2 rounded-[2px]";

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  /** Opens in a new tab with rel="noopener noreferrer". Off by default: links open in place. */
  newTab?: boolean;
  children: ReactNode;
}

function isInternal(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
}

/**
 * A text link. Paths starting with "/" go through next/link; anything else is a plain anchor.
 * Focus shows the cobalt ring from base.css.
 */
export function Link({ href, newTab = false, className, children, rel, target, ...rest }: LinkProps) {
  const cls = cx(linkClass, className);
  const tabProps = newTab ? { target: "_blank", rel: cx(rel, "noopener noreferrer") } : { target, rel };
  if (isInternal(href) && !newTab) {
    return (
      <NextLink href={href} className={cls} {...tabProps} {...rest}>
        {children}
      </NextLink>
    );
  }
  return (
    <a href={href} className={cls} {...tabProps} {...rest}>
      {children}
    </a>
  );
}
