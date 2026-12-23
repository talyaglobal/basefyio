"use client";

import { Check, ChevronDown, Languages } from "lucide-react";
import { serializeLocaleCookie, type AnyLocaleCode } from "@basefyio/i18n";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useSitePathname } from "@/components/i18n/locale-provider";
import { isUnlocalizedPath, localePrefix } from "@/lib/i18n/href";
import { Button } from "@/ui/button";
import { cx } from "@/ui/cx";
import styles from "./site-menu.module.css";

export interface LanguageOption {
  code: string;
  nativeName: string;
}

export interface LanguageSwitcherProps {
  current: LanguageOption;
  options: LanguageOption[];
  label: string;
  menuLabel: string;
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

/** "EN", "PT", "ZH": what the header button shows. */
export function shortLanguageCode(code: string): string {
  return code.split("-")[0].toUpperCase();
}

/** The same page in another language. */
export function useLanguageHref(): (code: string) => string {
  const pathname = useSitePathname();
  // A page that exists in one language leads to the home page of the chosen one.
  const path = isUnlocalizedPath(pathname) ? "/" : pathname;
  return (code) => {
    const prefix = localePrefix(code);
    // Rendered in the browser only (the menu is closed on the server), so the query is known.
    return (prefix && path === "/" ? prefix : `${prefix}${path}`) + window.location.search;
  };
}

/** The languages as plain links: a new language needs a new document, since the root layout holds <html lang>. */
export function LanguageList({
  options,
  current,
  hrefFor,
  listClassName,
  itemClassName,
  mark = false,
}: {
  options: LanguageOption[];
  current: string;
  hrefFor: (code: string) => string;
  listClassName?: string;
  itemClassName: string;
  /** Draws a check beside the current language. */
  mark?: boolean;
}): ReactNode {
  return (
    <ul className={listClassName}>
      {options.map((o) => (
        <li key={o.code}>
          <a
            href={hrefFor(o.code)}
            hrefLang={o.code}
            lang={o.code}
            aria-current={o.code === current ? "true" : undefined}
            onClick={() => remember(o.code)}
            className={itemClassName}
          >
            {o.nativeName}
            {mark && o.code === current ? <Check aria-hidden="true" size={16} strokeWidth={1.5} className="shrink-0" /> : null}
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * The language menu: a button with the current language, and the same page in every other one. The
 * names are rendered only while the menu is open, because a name in Cyrillic or Arabic on every page
 * would make every reader download that alphabet's font. The footer's button spells the language out
 * and its menu opens upward. `compact` is the header's: the short code, a menu that opens downward,
 * and the header's fit rules (no code when the row is tight, no button when the menu button takes
 * over, which carries the languages instead).
 */
export function LanguageSwitcher({ current, options, label, menuLabel, compact = false }: LanguageSwitcherProps & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonId = useId();
  const menuId = useId();
  const hrefFor = useLanguageHref();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      document.getElementById(buttonId)?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
      if (!compact) return;
      // After the press has moved focus: give it back to the button unless something else took it.
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) document.getElementById(buttonId)?.focus({ preventScroll: true });
      }, 0);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, buttonId, compact]);

  const toggle = () => setOpen((v) => !v);
  const name = `${label}: ${current.nativeName}`;

  return (
    <div ref={rootRef} className={compact ? "relative ms-1 hidden group-data-[fit=compact]/header:hidden lg:block" : "relative"}>
      {compact ? (
        <button /* design-lint-disable-line raw-element -- the grey of the GitHub and Docs links beside it; the ghost Button sets its own text colour and classes are not merged */
          type="button"
          id={buttonId}
          aria-haspopup="true"
          aria-expanded={open}
          aria-controls={menuId}
          aria-label={name}
          onClick={toggle}
          className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[10px] px-3 text-body font-medium text-muted-foreground transition-colors duration-fast ease-site hover:bg-hover hover:text-foreground group-data-[fit=tight]/header:px-2"
        >
          <Languages aria-hidden="true" size={18} strokeWidth={1.5} className="shrink-0" />
          <span className="group-data-[fit=tight]/header:hidden">{shortLanguageCode(current.code)}</span>
        </button>
      ) : (
        <Button
          id={buttonId}
          variant="ghost"
          size="sm"
          icon={Languages}
          iconEnd={ChevronDown}
          aria-expanded={open}
          aria-controls={menuId}
          aria-label={name}
          onClick={toggle}
        >
          {current.nativeName}
        </Button>
      )}
      {open ? (
        <nav
          id={menuId}
          aria-label={menuLabel}
          className={cx(
            "absolute z-40 w-56 overflow-y-auto rounded-[10px] border border-border bg-popover p-1 shadow-float",
            compact ? "end-0 top-full mt-2 max-h-[calc(100dvh-5rem)] overscroll-contain" : "bottom-full start-0 mb-2 max-h-80 md:end-0 md:start-auto",
          )}
        >
          <LanguageList
            options={options}
            current={current.code}
            hrefFor={hrefFor}
            mark={compact}
            itemClassName={cx(
              "flex h-control items-center rounded-[6px] px-2 text-body text-foreground transition-colors duration-fast hover:bg-hover aria-[current=true]:bg-selected aria-[current=true]:font-medium",
              compact && "justify-between gap-2",
            )}
          />
        </nav>
      ) : null}
    </div>
  );
}

/**
 * The language row of the mobile menu, in the manner of its other rows: the current language, which
 * opens to the list. The list is rendered only while the row is open, for the same reason as above.
 */
export function LanguageRow({ current, options, label, menuLabel }: LanguageSwitcherProps) {
  const [open, setOpen] = useState(false);
  const hrefFor = useLanguageHref();

  return (
    <details className={cx(styles.row, "group")} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex h-[52px] cursor-pointer list-none items-center justify-between text-prose-lg font-medium text-foreground focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <Languages aria-hidden="true" size={18} strokeWidth={1.75} className="text-muted-foreground" />
          <span className="sr-only">{`${label}: `}</span>
          <span lang={current.code}>{current.nativeName}</span>
        </span>
        <ChevronDown aria-hidden="true" size={18} strokeWidth={1.75} className={cx(styles.chevron, "text-muted-foreground")} />
      </summary>
      {open ? (
        <nav aria-label={menuLabel}>
          <LanguageList
            options={options}
            current={current.code}
            hrefFor={hrefFor}
            mark
            listClassName="-mx-2 flex flex-col pb-3 sm:grid sm:grid-cols-2 sm:gap-x-4"
            itemClassName="flex min-h-11 items-center justify-between gap-2 rounded-[10px] px-2 text-prose text-foreground transition-colors duration-fast hover:bg-hover aria-[current=true]:bg-selected aria-[current=true]:font-medium"
          />
        </nav>
      ) : null}
    </details>
  );
}
