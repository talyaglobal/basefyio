"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/ui/button";
import { TextButton } from "@/ui/text-button";
import { DocsSidebar, type DocsTreeText } from "./docs-sidebar";

export type DocsDrawerText = Record<"open" | "label" | "closeMenu" | "title" | "close", string> & { tree: DocsTreeText };

/**
 * Below lg the sidebar is hidden; "Pages" opens the whole tree (every tab) in a drawer from the
 * left. It closes on navigation, on Escape and on the backdrop, and gives focus back to the button.
 */
export function DocsMobileNav({ text }: { text: DocsDrawerText }) {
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
        {text.open}
      </Button>

      {/* In a portal: the docs bar is sticky (its own stacking layer), which would keep the drawer under the site header. */}
      {open ? createPortal(
        <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={text.label}>
          <TextButton aria-label={text.closeMenu} tabIndex={-1} className="absolute inset-0 bg-foreground/40" onClick={() => setOpen(false)}>
            {""}
          </TextButton>
          <div id={drawerId} data-docs-scroll tabIndex={-1} className="absolute inset-y-0 left-0 w-80 max-w-[85vw] overflow-y-auto border-r border-border bg-background p-4 shadow-float outline-none">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-title-sm text-foreground">{text.title}</span>
              <Button variant="ghost" size="sm" icon={X} onClick={() => setOpen(false)}>
                {text.close}
              </Button>
            </div>
            <DocsSidebar mode="all" text={text.tree} />
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
