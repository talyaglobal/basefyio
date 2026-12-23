import { LocaleAnchor, LocaleLink } from "@/ui/locale-link";
import { externalLinkProps } from "@/lib/external-link";
import type { AnchorHTMLAttributes, ReactNode } from "react";

export interface NavLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  children: ReactNode;
}

/**
 * A navigation link in the header, menus and footer: ink text, no underline until hover.
 * (Links inside running text use the cobalt Link from src/ui.) Site paths go through next/link;
 * other hosts (docs, status, the dashboard) and mailto: are plain anchors.
 */
export function NavLink({ href, children, ...rest }: NavLinkProps) {
  if (href.startsWith("/") && !href.startsWith("//")) {
    return (
      <LocaleLink href={href} {...rest}>
        {children}
      </LocaleLink>
    );
  }
  return (
    <LocaleAnchor href={href} {...externalLinkProps(href)} {...rest}>
      {children}
    </LocaleAnchor>
  );
}
