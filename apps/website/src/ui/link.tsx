import { LocaleAnchor, LocaleLink } from "./locale-link";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { isExternalHref } from "@/lib/external-link";
import { cx } from "./cx";

/** Shared look of every text link: cobalt, always underlined, thicker underline on hover. */
export const linkClass =
  "text-link underline decoration-1 underline-offset-[3px] hover:decoration-2 rounded-[2px]";

/**
 * Links inside cards and list rows: muted ink, no underline until hover. Links inside running
 * prose keep linkClass.
 */
export const quietLinkClass =
  "text-muted-foreground underline-offset-[3px] decoration-1 hover:text-foreground hover:underline rounded-[2px]";

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  /** Opens in a new tab with rel="noopener noreferrer". Default: on for links to other sites, off for our own pages. */
  newTab?: boolean;
  /** "prose" (default): cobalt and underlined. "quiet": muted, underline on hover; for cards and list rows. */
  variant?: "prose" | "quiet";
  children: ReactNode;
}

function isInternal(href: string): boolean {
  return href.startsWith("/") && !href.startsWith("//");
}

/**
 * A text link. Paths starting with "/" go through next/link; anything else is a plain anchor.
 * Focus shows the cobalt ring from base.css.
 */
export function Link({ href, newTab: newTabProp,  variant = "prose", className, children, rel, target, ...rest }: LinkProps) {
  const newTab = newTabProp ?? isExternalHref(href);
  const cls = cx(variant === "quiet" ? quietLinkClass : linkClass, className);
  const tabProps = newTab ? { target: "_blank", rel: cx(rel, "noopener noreferrer") } : { target, rel };
  if (isInternal(href) && !newTab) {
    return (
      <LocaleLink href={href} className={cls} {...tabProps} {...rest}>
        {children}
      </LocaleLink>
    );
  }
  return (
    <LocaleAnchor href={href} className={cls} {...tabProps} {...rest}>
      {children}
    </LocaleAnchor>
  );
}
