"use client";

import { ChevronDown, Languages } from "lucide-react";
import { serializeLocaleCookie, type AnyLocaleCode } from "@basefyio/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { useSitePathname } from "@/components/i18n/locale-provider";
import { isUnlocalizedPath, localePrefix } from "@/lib/i18n/href";
import { Button } from "@/ui/button";

export interface LanguageOption {
  code: string;
  nativeName: string;
}

/** Remembers the reader's explicit choice for every basefyio host, before the link is followed. */
function remember(code: string) {
  try {
    document.cookie = serializeLocaleCookie(code as AnyLocaleCode, {
      hostname: window.location.hostname,
      secure: window.location.protocol === "https:",
    });
  } catch {
    /* Cookies are blocked: the address still carries the language. */
  }
}

/**
 * The language menu of the footer: a button with the current language, and the same page in every
 * other one. The names are rendered only while the menu is open, because a name in Cyrillic or
 * Arabic on every page would make every reader download that alphabet's font. The links are plain
 * anchors: a new language needs a new document, since the root layout holds <html lang>.
 */
export function LanguageSwitcher({ current, options, label, menuLabel }: { current: LanguageOption; options: LanguageOption[]; label: string; menuLabel: string }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonId = useId();
  const menuId = useId();
  const pathname = useSitePathname();
  // A page that exists in one language leads to the home page of the chosen one.
  const path = isUnlocalizedPath(pathname) ? "/" : pathname;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      document.getElementById(buttonId)?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, buttonId]);

  const hrefFor = (code: string) => {
    const prefix = localePrefix(code);
    // Rendered in the browser only (the menu is closed on the server), so the query is known.
    return (prefix && path === "/" ? prefix : `${prefix}${path}`) + window.location.search;
  };

  return (
    <div ref={rootRef} className="relative">
      <Button
        id={buttonId}
        variant="ghost"
        size="sm"
        icon={Languages}
        iconEnd={ChevronDown}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`${label}: ${current.nativeName}`}
        onClick={() => setOpen((v) => !v)}
      >
        {current.nativeName}
      </Button>
      {open ? (
        <nav
          id={menuId}
          aria-label={menuLabel}
          className="absolute bottom-full start-0 z-40 mb-2 max-h-80 w-56 overflow-y-auto rounded-[10px] border border-border bg-popover p-1 shadow-float md:end-0 md:start-auto"
        >
          <ul>
            {options.map((o) => (
              <li key={o.code}>
                <a
                  href={hrefFor(o.code)}
                  hrefLang={o.code}
                  lang={o.code}
                  aria-current={o.code === current.code ? "true" : undefined}
                  onClick={() => remember(o.code)}
                  className="flex h-control items-center rounded-[6px] px-2 text-body text-foreground transition-colors duration-fast hover:bg-hover aria-[current=true]:bg-selected aria-[current=true]:font-medium"
                >
                  {o.nativeName}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
