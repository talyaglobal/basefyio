import NextLink from "next/link";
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
      <NextLink href={href} {...rest}>
        {children}
      </NextLink>
    );
  }
  return (
    <a href={href} {...externalLinkProps(href)} {...rest}>
      {children}
    </a>
  );
}
