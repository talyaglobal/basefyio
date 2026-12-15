"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Button } from "@/ui/button";
import { NavLink } from "./nav-link";
import type { NavItem } from "./nav";

interface MobileMenuProps {
  platform: NavItem[];
  more: NavItem[];
  main: NavItem[];
  /** Sign in, or nothing when the visitor is signed in (the header then shows Open dashboard). */
  signIn: NavItem | null;
}

const linkClass = "flex min-h-10 items-center text-prose text-foreground";

/**
 * Below the lg breakpoint the header keeps the logo, its one button and this toggle. The list it
 * opens is the header's own list written out in full: Product's two columns, then Docs, Pricing,
 * Changelog, Blog and Sign in. It drops down under the header (no drawer, no backdrop) and
 * closes on Escape and on navigation.
 */
export function MobileMenu({ platform, more, main, signIn }: MobileMenuProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonId = useId();
  const pathname = usePathname();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        document.getElementById(buttonId)?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, buttonId]);

  return (
    <>
      <Button
        id={buttonId}
        variant="ghost"
        icon={open ? X : Menu}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpen((v) => !v)}
        className="w-control px-0"
      >
        {null}
      </Button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute inset-x-0 top-full max-h-[calc(100dvh-3.5rem)] overflow-y-auto border-b border-border bg-background"
      >
        <nav aria-label="Site" className="mx-auto w-full max-w-6xl px-6 pb-6 pt-2">
          <Group title="Platform" items={platform} />
          <Group title="More" items={more} />
          <ul className="mt-2 flex flex-col border-t border-border pt-2">
            {main.map((item) => (
              <li key={item.label}>
                <NavLink href={item.href} className={linkClass}>
                  {item.label}
                </NavLink>
              </li>
            ))}
            {signIn ? (
              <li>
                <NavLink href={signIn.href} className={linkClass}>
                  {signIn.label}
                </NavLink>
              </li>
            ) : null}
          </ul>
        </nav>
      </div>
    </>
  );
}

function Group({ title, items }: { title: string; items: NavItem[] }) {
  return (
    <div className="py-2">
      <p className="pb-1 text-body-sm font-medium text-muted-foreground">{title}</p>
      <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.label}>
            <NavLink href={item.href} className={linkClass}>
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
