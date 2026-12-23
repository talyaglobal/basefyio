"use client";

import { ChevronDown, Menu, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { useSitePathname } from "@/components/i18n/locale-provider";
import { cx } from "@/ui/cx";
import { Glyph, GithubMark } from "@/ui/glyph";
import { Logo } from "@/ui/logo";
import { LanguageRow, type LanguageSwitcherProps } from "./language-switcher";
import { HiringBadge, StatusDot } from "./menu-parts";
import { NavLink } from "./nav-link";
import type { NavItem } from "./nav";
import type { ShellStatus } from "./shell-data";
import styles from "./site-menu.module.css";

export type MobileSection =
  | { kind: "group"; id: string; title: string; items: NavItem[] }
  | { kind: "link"; item: NavItem };

/** The words of the sheet besides the links, in the reader's language (shell.mobileMenu, shell.nav). */
export type MobileMenuText = Record<"open" | "title" | "close" | "main" | "homeLink" | "hiring", string>;

export interface MobileMenuProps {
  text: MobileMenuText;
  home: string;
  /** In order: Product, Developers (rows that open), Pricing, Docs (plain rows), Company. */
  sections: MobileSection[];
  /** Short links under the rows (Compare, Use cases, Integrations). */
  extras: NavItem[];
  careersHref: string;
  openRoles?: number;
  status: ShellStatus | null;
  /** Sign in, or nothing when the visitor is signed in. */
  signIn: NavItem | null;
  /** Start a project, or Dashboard for a signed-in visitor. */
  primary: NavItem;
  /** Given only when more than one language is switched on: the last row chooses one. */
  languages?: LanguageSwitcherProps;
}

const FOCUSABLE = 'a[href], button:not([disabled]), summary, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Below lg: the menu button opens a full-screen sheet. Product, Developers and Company are rows
 * that open in place (glyph, title, one-line description per link); Pricing and Docs are plain
 * rows. Sign in and Start a project stay pinned at the bottom. While it is open the page does not
 * scroll and Tab stays inside the sheet; Escape, the close button, a link and any navigation
 * close it, and focus goes back to the menu button.
 */
export function MobileMenu({ text, home, sections, extras, careersHref, openRoles = 0, status, signIn, primary, languages }: MobileMenuProps) {
  const [open, setOpen] = useState(false);
  const sheetId = useId();
  const buttonId = useId();
  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement>(null);
  const pathname = useSitePathname();

  const close = useCallback(
    (restoreFocus = true) => {
      setOpen(false);
      if (restoreFocus) requestAnimationFrame(() => document.getElementById(buttonId)?.focus());
    },
    [buttonId],
  );

  // Navigation closes the sheet.
  useEffect(() => setOpen(false), [pathname]);

  // Scroll lock, focus on open, Escape, Tab kept inside, closing when the window grows past lg.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    root.dataset.siteMenu = "open";
    sheetRef.current?.querySelector<HTMLElement>("[data-sheet-close]")?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== "Tab" || !sheetRef.current) return;
      const nodes = Array.from(sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (n) => n.offsetParent !== null || n === document.activeElement,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && (document.activeElement === first || !sheetRef.current.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !sheetRef.current.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    const wide = window.matchMedia("(min-width: 1024px)");
    const onWide = () => {
      if (wide.matches) close(false);
    };
    document.addEventListener("keydown", onKey);
    wide.addEventListener("change", onWide);
    return () => {
      root.style.overflow = previousOverflow;
      delete root.dataset.siteMenu;
      document.removeEventListener("keydown", onKey);
      wide.removeEventListener("change", onWide);
    };
  }, [open, close]);

  const onPick = () => close(false);

  return (
    <>
      <Button
        id={buttonId}
        variant="ghost"
        icon={Menu}
        aria-expanded={open}
        aria-controls={sheetId}
        aria-haspopup="dialog"
        aria-label={text.open}
        onClick={() => setOpen(true)}
        size="lg"
        className="w-10 px-0"
      >
        {null}
      </Button>

      {open ? (
        <div
          id={sheetId}
          ref={sheetRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={cx(styles.sheet, "fixed inset-0 z-50 flex flex-col bg-background")}
        >
          <h2 id={titleId} className="sr-only">
            {text.title}
          </h2>
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-6">
            <NavLink href={home} onClick={onPick} className="inline-flex min-h-10 items-center rounded-[6px] text-foreground">
              <Logo height={20} title={text.homeLink} />
            </NavLink>
            <Button
              data-sheet-close=""
              variant="ghost"
              icon={X}
              aria-label={text.close}
              onClick={() => close()}
              size="lg"
              className="-mr-2 w-10 px-0"
            >
              {null}
            </Button>
          </div>

          <nav aria-label={text.main} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-8">
            <ul className="flex flex-col">
              {sections.map((section) =>
                section.kind === "link" ? (
                  <li key={section.item.href} className="border-b border-border">
                    <NavLink
                      href={section.item.href}
                      onClick={onPick}
                      aria-current={section.item.href === pathname ? "page" : undefined}
                      className="flex h-[52px] items-center text-prose-lg font-medium text-foreground aria-[current=page]:text-brand-text"
                    >
                      {section.item.label}
                    </NavLink>
                  </li>
                ) : (
                  <li key={section.id} className="border-b border-border">
                    <details className={cx(styles.row, "group")}>
                      <summary className="flex h-[52px] cursor-pointer list-none items-center justify-between text-prose-lg font-medium text-foreground focus-visible:outline-offset-[-2px] [&::-webkit-details-marker]:hidden">
                        {section.title}
                        <ChevronDown aria-hidden="true" size={18} strokeWidth={1.75} className={cx(styles.chevron, "text-muted-foreground")} />
                      </summary>
                      <ul className="-mx-2 flex flex-col pb-3 sm:grid sm:grid-cols-2 sm:gap-x-4">
                        {section.items.map((entry) => (
                          <li key={entry.href}>
                            <SheetLink
                              entry={entry}
                              onPick={onPick}
                              current={entry.href === pathname}
                              badge={entry.href === careersHref && openRoles > 0 ? <HiringBadge>{text.hiring}</HiringBadge> : null}
                              trailing={entry.glyph === "status" && status ? <StatusDot status={status} /> : null}
                            />
                          </li>
                        ))}
                      </ul>
                    </details>
                  </li>
                ),
              )}
              {languages ? (
                <li className="border-b border-border">
                  <LanguageRow {...languages} />
                </li>
              ) : null}
            </ul>

            {extras.length > 0 ? (
              <ul className="mt-4 flex flex-wrap gap-x-6">
                {extras.map((entry) => (
                  <li key={entry.href}>
                    <NavLink
                      href={entry.href}
                      onClick={onPick}
                      className="inline-flex min-h-10 items-center text-body font-medium text-muted-foreground transition-colors duration-fast hover:text-foreground"
                    >
                      {entry.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            ) : null}
          </nav>

          <div className="shrink-0 border-t border-border bg-background px-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
            {/* Equal halves; a label too long for its half takes what it needs, or a line of its own. */}
            <div className="flex flex-wrap gap-3">
              {signIn ? (
                <Button href={signIn.href} variant="secondary" size="xl" onClick={onPick} className="min-w-max flex-1 basis-[calc(50%-0.375rem)]">
                  {signIn.label}
                </Button>
              ) : null}
              <Button href={primary.href} variant="primary" size="xl" onClick={onPick} className="min-w-max flex-1 basis-[calc(50%-0.375rem)]">
                {primary.label}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function SheetLink({
  entry,
  onPick,
  current,
  badge,
  trailing,
}: {
  entry: NavItem;
  onPick: () => void;
  current: boolean;
  badge?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <NavLink
      href={entry.href}
      onClick={onPick}
      aria-current={current ? "page" : undefined}
      className="flex min-h-[60px] items-center gap-3 rounded-[10px] px-2 py-2 transition-colors duration-fast hover:bg-hover"
    >
      <span className="flex size-6 shrink-0 items-center justify-center text-brand-text">
        {entry.glyph ? <Glyph name={entry.glyph} size={24} /> : <GithubMark size={20} className="text-foreground" />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="flex items-center gap-2 text-prose font-medium text-foreground">
          {entry.label}
          {badge}
          {trailing}
        </span>
        {entry.description ? <span className="text-body-sm text-muted-foreground">{entry.description}</span> : null}
      </span>
    </NavLink>
  );
}
