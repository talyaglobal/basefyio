"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cx } from "@/ui/cx";

/**
 * The sticky header element. Its hairline appears once the page has scrolled more than 8px, so
 * at the top the header sits flush on the page. A passive scroll listener, nothing else.
 */
export function HeaderFrame({ className, children }: { className?: string; children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return (
    <header
      data-scrolled={scrolled}
      className={cx(
        "sticky top-0 z-40 border-b bg-background transition-colors duration-moderate ease-site",
        scrolled ? "border-border" : "border-transparent",
        className,
      )}
    >
      {children}
    </header>
  );
}
