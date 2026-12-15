"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { Button } from "@/ui/button";
import { TextButton } from "@/ui/text-button";
import { DocsNav } from "./docs-nav";
import { DocsSearch } from "./docs-search";

/**
 * Below the md breakpoint the sidebar is hidden, so this button opens the same
 * search and navigation in a drawer. It closes on navigation and on Escape.
 */
export function DocsMobileNav() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="md:hidden">
      <Button
        variant="secondary"
        icon={Menu}
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-controls="docs-mobile-drawer"
      >
        Menu
      </Button>

      {open && (
        <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Documentation menu">
          <TextButton
            aria-label="Close documentation menu"
            className="absolute inset-0 bg-foreground/40"
            onClick={() => setOpen(false)}
          >
            {""}
          </TextButton>
          <div
            id="docs-mobile-drawer"
            className="absolute inset-y-0 left-0 w-72 max-w-[85vw] overflow-y-auto border-r border-border bg-background p-4 shadow-float"
          >
            <div className="mb-4 flex items-center justify-between">
              <span className="text-body font-medium">Documentation</span>
              <Button variant="ghost" size="sm" icon={X} onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>
            <DocsSearch />
            <DocsNav />
          </div>
        </div>
      )}
    </div>
  );
}
