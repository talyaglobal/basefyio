"use client";

import { ChevronDown } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { NavLink } from "./nav-link";
import type { NavItem } from "./nav";

interface ProductMenuProps {
  platform: NavItem[];
  more: NavItem[];
}

/**
 * The Product disclosure of the header: two columns of plain links with a one-line description
 * each. No icons, no cards. Opens on click, closes on Escape (focus returns to the button), on a
 * click outside and on navigation.
 */
export function ProductMenu({ platform, more }: ProductMenuProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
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
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, buttonId]);

  return (
    <div ref={wrapRef} className="relative">
      <Button
        id={buttonId}
        variant="ghost"
        iconEnd={ChevronDown}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="aria-expanded:bg-hover"
      >
        Product
      </Button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute left-0 top-full z-50 mt-2 w-[40rem] rounded-[8px] border border-border bg-popover p-4 shadow-float"
      >
        <div className="grid grid-cols-2 gap-6">
          <MenuColumn title="Platform" items={platform} onPick={() => setOpen(false)} />
          <MenuColumn title="More" items={more} onPick={() => setOpen(false)} />
        </div>
      </div>
    </div>
  );
}

function MenuColumn({ title, items, onPick }: { title: string; items: NavItem[]; onPick: () => void }) {
  return (
    <div>
      <p className="px-2 pb-2 text-body-sm font-medium text-muted-foreground">{title}</p>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li key={item.label}>
            <NavLink
              href={item.href}
              onClick={onPick}
              className="flex flex-col rounded-[6px] px-2 py-1.5 transition-colors duration-fast hover:bg-hover"
            >
              <span className="text-body font-medium text-foreground">{item.label}</span>
              {item.description ? <span className="text-body-sm text-muted-foreground">{item.description}</span> : null}
            </NavLink>
          </li>
        ))}
      </ul>
    </div>
  );
}
