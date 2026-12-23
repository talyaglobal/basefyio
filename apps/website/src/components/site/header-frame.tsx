"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/ui/cx";

/**
 * The sticky header element. Its hairline appears once the page has scrolled more than 8px, so
 * at the top the header sits flush on the page. A passive scroll listener for that.
 *
 * From lg it also watches that the row fits, because labels in another language can be a third
 * longer than the English ones: data-fit="tight" closes up the spacing, data-fit="compact" trades
 * the menus for the menu button. A row that fits gets no attribute.
 */
export function HeaderFrame({ className, children }: { className?: string; children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);

  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const header = ref.current;
    const row = header?.querySelector<HTMLElement>("[data-header-row]");
    if (!header || !row) return;
    const wide = window.matchMedia("(min-width: 1024px)");
    const overflows = () => {
      const end = row.lastElementChild;
      return !!end && end.getBoundingClientRect().right > row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight) + 0.5;
    };
    const fit = () => {
      delete header.dataset.fit;
      if (!wide.matches || !overflows()) return;
      header.dataset.fit = "tight";
      if (overflows()) header.dataset.fit = "compact";
    };
    fit();
    // The parts change size when the web font arrives, the row when the window does.
    const observer = new ResizeObserver(fit);
    for (const el of [row, ...row.querySelectorAll(":scope > *, :scope > * > *")]) observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  return (
    <header
      ref={ref}
      data-scrolled={scrolled}
      className={cx(
        "group/header sticky top-0 z-40 border-b bg-background transition-colors duration-moderate ease-site",
        scrolled ? "border-border" : "border-transparent",
        className,
      )}
    >
      {children}
    </header>
  );
}
