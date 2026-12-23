"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/ui/button";
import { TextButton } from "@/ui/text-button";
import { DocsSidebar } from "./docs-sidebar";

/**
 * Below lg the sidebar is hidden; "Pages" opens the whole tree (every tab) in a drawer from the
 * left. It closes on navigation, on Escape and on the backdrop, and gives focus back to the button.
 */
export function DocsMobileNav() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const buttonId = useId();
  const drawerId = useId();

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    document.getElementById(drawerId)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        document.getElementById(buttonId)?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, buttonId, drawerId]);

  return (
    <div className="lg:hidden">
      <Button id={buttonId} variant="ghost" size="sm" icon={Menu} onClick={() => setOpen(true)} aria-expanded={open} aria-controls={drawerId}>
        Pages
      </Button>

      {/* In a portal: the docs bar is sticky (its own stacking layer), which would keep the drawer under the site header. */}
      {open ? createPortal(
        <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Documentation menu">
          <TextButton aria-label="Close documentation menu" tabIndex={-1} className="absolute inset-0 bg-foreground/40" onClick={() => setOpen(false)}>
            {""}
          </TextButton>
          <div id={drawerId} data-docs-scroll tabIndex={-1} className="absolute inset-y-0 left-0 w-80 max-w-[85vw] overflow-y-auto border-r border-border bg-background p-4 shadow-float outline-none">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-title-sm text-foreground">Documentation</span>
              <Button variant="ghost" size="sm" icon={X} onClick={() => setOpen(false)}>
                Close
              </Button>
            </div>
            <DocsSidebar mode="all" />
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
