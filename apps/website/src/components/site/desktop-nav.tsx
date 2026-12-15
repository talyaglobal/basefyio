"use client";

import * as NavigationMenu from "@radix-ui/react-navigation-menu";
import { ArrowRight, ChevronDown } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/ui/cx";
import { Glyph, GithubMark } from "@/ui/glyph";
import { NavLink } from "./nav-link";
import type { NavItem, SiteNav } from "./nav";
import type { ShellRelease, ShellStatus } from "./shell-data";
import { HiringBadge, StatusDot } from "./menu-parts";
import styles from "./site-menu.module.css";

export interface DesktopNavProps {
  nav: Pick<SiteNav, "product" | "developers" | "company" | "pricing" | "docs" | "careers">;
  /** The newest release for the Product menu's card; null shows the self-hosting card. */
  release: ShellRelease | null;
  /** Formatted date of that release ("14 Dec 2026"). */
  releaseDate: string | null;
  /** Live service state for the Status item; null shows no dot. */
  status: ShellStatus | null;
  /** Published postings; above zero the Careers item says "Hiring". */
  openRoles?: number;
  /** The self-hosting command for the card shown when the changelog does not answer. */
  selfHostCommand: string;
  selfHostHref: string;
}

/** Panel widths (plan 4.1); the panel is placed under its trigger and kept inside the header row. */
const PANEL_WIDTH: Record<string, number> = { product: 880, developers: 600, company: 300 };

const triggerClass = cx(
  "inline-flex h-9 items-center gap-1 rounded-[10px] px-3 text-body font-medium text-foreground",
  "transition-colors duration-fast ease-site hover:bg-hover data-[state=open]:bg-hover",
  "aria-[current=page]:text-brand-text",
);

/**
 * The header's navigation from lg up: Product, Developers, Pricing, Docs, Company. The three
 * menus share one panel (Radix navigation menu) that changes size and slides to sit under the
 * trigger that opened it. Opens on hover after a short intent delay and on click, Enter or Space;
 * Escape and a click outside close it; arrow keys move between triggers and through a menu.
 */
export function DesktopNav({ nav, release, releaseDate, status, openRoles = 0, selfHostCommand, selfHostHref }: DesktopNavProps) {
  const pathname = usePathname();
  const [value, setValue] = useState("");
  const [x, setX] = useState(0);
  const [instant, setInstant] = useState(true);
  const rootRef = useRef<HTMLElement>(null);
  const openedAt = useRef(0);
  const pressedAt = useRef(0);
  const prev = useRef("");

  // Navigation closes the menu.
  useLayoutEffect(() => setValue(""), [pathname]);

  // Place the panel under the open trigger, inside the header row.
  useLayoutEffect(() => {
    if (!value) {
      prev.current = "";
      return;
    }
    const root = rootRef.current;
    const row = root?.closest<HTMLElement>("[data-header-row]");
    const trigger = root?.querySelector<HTMLElement>(`[data-menu-trigger="${value}"]`);
    if (!row || !trigger) return;
    const rowBox = row.getBoundingClientRect();
    const style = getComputedStyle(row);
    const padL = parseFloat(style.paddingLeft) || 0;
    const padR = parseFloat(style.paddingRight) || 0;
    const width = PANEL_WIDTH[value] ?? 0;
    const want = trigger.getBoundingClientRect().left - rowBox.left;
    const max = rowBox.width - padR - width;
    setInstant(prev.current === "");
    setX(Math.max(padL, Math.min(want, max)));
    prev.current = value;
  }, [value]);

  const onValueChange = useCallback((next: string) => {
    // A click that lands right after hover opened the menu would close it again: keep it open.
    if (next === "" && Date.now() - openedAt.current < 400 && Date.now() - pressedAt.current < 100) return;
    if (next) openedAt.current = Date.now();
    setValue(next);
  }, []);

  const onTriggerPointerDown = () => {
    pressedAt.current = Date.now();
  };

  const isCurrent = (href: string) => href === pathname || (href !== "/" && pathname?.startsWith(`${href}/`));

  return (
    <NavigationMenu.Root
      ref={rootRef}
      value={value}
      onValueChange={onValueChange}
      delayDuration={80}
      skipDelayDuration={300}
      aria-label="Main"
      className="hidden lg:block"
    >
      <NavigationMenu.List className="flex items-center gap-0.5">
        <NavigationMenu.Item value="product">
          <Trigger value="product" onPointerDown={onTriggerPointerDown}>
            Product
          </Trigger>
          <NavigationMenu.Content className={cx(styles.content, "absolute left-0 top-0 w-[880px]")}>
            <ProductPanel
              nav={nav.product}
              release={release}
              releaseDate={releaseDate}
              selfHostCommand={selfHostCommand}
              selfHostHref={selfHostHref}
            />
          </NavigationMenu.Content>
        </NavigationMenu.Item>

        <NavigationMenu.Item value="developers">
          <Trigger value="developers" onPointerDown={onTriggerPointerDown}>
            Developers
          </Trigger>
          <NavigationMenu.Content className={cx(styles.content, "absolute left-0 top-0 w-[600px]")}>
            <DevelopersPanel nav={nav.developers} status={status} />
          </NavigationMenu.Content>
        </NavigationMenu.Item>

        <NavigationMenu.Item>
          <NavigationMenu.Link asChild active={isCurrent(nav.pricing.href)}>
            <NavLink href={nav.pricing.href} className={triggerClass} aria-current={isCurrent(nav.pricing.href) ? "page" : undefined}>
              {nav.pricing.label}
            </NavLink>
          </NavigationMenu.Link>
        </NavigationMenu.Item>

        <NavigationMenu.Item>
          <NavigationMenu.Link asChild>
            <NavLink href={nav.docs.href} className={triggerClass}>
              {nav.docs.label}
            </NavLink>
          </NavigationMenu.Link>
        </NavigationMenu.Item>

        <NavigationMenu.Item value="company">
          <Trigger value="company" onPointerDown={onTriggerPointerDown}>
            Company
          </Trigger>
          <NavigationMenu.Content className={cx(styles.content, "absolute left-0 top-0 w-[300px]")}>
            <div className="p-3">
              <ul className="flex flex-col gap-0.5">
                {nav.company.map((entry) => (
                  <li key={entry.label}>
                    <MenuLink
                      entry={entry}
                      current={isCurrent(entry.href)}
                      badge={entry.href === nav.careers.href && openRoles > 0 ? <HiringBadge /> : null}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </NavigationMenu.Content>
        </NavigationMenu.Item>
      </NavigationMenu.List>

      <div
        data-instant={instant}
        className={cx(styles.positioner, "absolute left-0 top-full z-50 pt-2")}
        style={{ transform: `translateX(${x}px)` }}
      >
        <NavigationMenu.Viewport
          className={cx(styles.viewport, "relative overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-window")}
        />
      </div>
    </NavigationMenu.Root>
  );
}

function Trigger({ value, children, onPointerDown }: { value: string; children: ReactNode; onPointerDown: () => void }) {
  return (
    <NavigationMenu.Trigger data-menu-trigger={value} onPointerDown={onPointerDown} className={triggerClass}>
      {children}
      <ChevronDown aria-hidden="true" size={14} strokeWidth={1.75} className={cx(styles.chevron, "text-muted-foreground")} />
    </NavigationMenu.Trigger>
  );
}

/** One menu row: glyph, title, one-line description. The whole row is the link. */
function MenuLink({
  entry,
  current = false,
  badge,
  trailing,
  icon,
}: {
  entry: NavItem;
  current?: boolean;
  badge?: ReactNode;
  trailing?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <NavigationMenu.Link asChild active={current}>
      <NavLink
        href={entry.href}
        aria-current={current ? "page" : undefined}
        className="group flex items-start gap-3 rounded-[10px] p-2.5 transition-colors duration-fast ease-site hover:bg-hover focus-visible:bg-hover"
      >
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center text-brand-text">
          {icon ?? (entry.glyph ? <Glyph name={entry.glyph} size={24} /> : null)}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-2 text-body font-medium text-foreground">
            {entry.label}
            {badge}
            {trailing}
          </span>
          {entry.description ? <span className="text-body-sm text-muted-foreground">{entry.description}</span> : null}
        </span>
      </NavLink>
    </NavigationMenu.Link>
  );
}

/** A compact row for the side lists (Explore, Learn): 20px glyph and the title. */
function CompactLink({ entry }: { entry: NavItem }) {
  return (
    <NavigationMenu.Link asChild>
      <NavLink
        href={entry.href}
        className="flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-body font-medium text-foreground transition-colors duration-fast ease-site hover:bg-hover focus-visible:bg-hover"
      >
        {entry.glyph ? <Glyph name={entry.glyph} size={20} className="text-brand-text" /> : null}
        {entry.label}
      </NavLink>
    </NavigationMenu.Link>
  );
}

function GroupLabel({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <p id={id} className="px-2.5 pb-1.5 pt-1 text-caption text-faint">
      {children}
    </p>
  );
}

function ProductPanel({
  nav,
  release,
  releaseDate,
  selfHostCommand,
  selfHostHref,
}: {
  nav: SiteNav["product"];
  release: ShellRelease | null;
  releaseDate: string | null;
  selfHostCommand: string;
  selfHostHref: string;
}) {
  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-[1fr_1fr_280px] gap-3 p-3">
        <section aria-labelledby="menu-platform">
          <GroupLabel id="menu-platform">Platform</GroupLabel>
          <ul className="flex flex-col gap-0.5">
            {nav.platform.map((entry) => (
              <li key={entry.label}>
                <MenuLink entry={entry} />
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="menu-more">
          <GroupLabel id="menu-more">Build more</GroupLabel>
          <ul className="flex flex-col gap-0.5">
            {nav.more.map((entry) => (
              <li key={entry.label}>
                <MenuLink entry={entry} />
              </li>
            ))}
          </ul>
        </section>
        <div className="flex flex-col gap-3 rounded-[10px] bg-subtle p-2 dark:bg-muted">
          <section aria-labelledby="menu-explore">
            <GroupLabel id="menu-explore">Explore</GroupLabel>
            <ul className="flex flex-col">
              {nav.explore.map((entry) => (
                <li key={entry.label}>
                  <CompactLink entry={entry} />
                </li>
              ))}
            </ul>
          </section>
          {release ? (
            <ReleaseCard release={release} date={releaseDate} />
          ) : (
            <SelfHostCard command={selfHostCommand} href={selfHostHref} />
          )}
        </div>
      </div>
      <div className="flex h-11 items-center border-t border-border px-6">
        <NavigationMenu.Link asChild>
          <NavLink
            href={nav.limits.href}
            className="group inline-flex items-center gap-1.5 rounded-[6px] text-body font-medium text-foreground transition-colors duration-fast ease-site hover:text-brand-text"
          >
            {nav.limits.label}
            <ArrowRight aria-hidden="true" size={14} strokeWidth={1.75} className="text-muted-foreground group-hover:text-brand-text" />
          </NavLink>
        </NavigationMenu.Link>
      </div>
    </div>
  );
}

/** The newest release: version in mono, date, title; the whole card links to its notes. */
function ReleaseCard({ release, date }: { release: ShellRelease; date: string | null }) {
  return (
    <NavigationMenu.Link asChild>
      <NavLink
        href={release.href}
        className="group flex flex-col gap-1.5 rounded-[10px] border border-border bg-background p-3 shadow-raised transition-[border-color,box-shadow] duration-fast ease-site hover:border-border-strong"
      >
        <span className="flex items-center gap-2 text-caption text-faint">
          <span>Latest release</span>
          {date ? (
            <>
              <span aria-hidden="true">·</span>
              <time dateTime={release.date}>{date}</time>
            </>
          ) : null}
        </span>
        <span className="flex items-baseline gap-2">
          <code className="text-body-sm font-medium text-brand-text">v{release.version}</code>
        </span>
        <span className="line-clamp-2 text-body font-medium text-foreground">{release.title}</span>
        <span className="mt-0.5 inline-flex items-center gap-1 text-body-sm text-muted-foreground group-hover:text-brand-text">
          Read the changelog
          <ArrowRight aria-hidden="true" size={13} strokeWidth={1.75} />
        </span>
      </NavLink>
    </NavigationMenu.Link>
  );
}

/** Shown when the changelog does not answer: the real self-hosting command and its guide. */
function SelfHostCard({ command, href }: { command: string; href: string }) {
  return (
    <NavigationMenu.Link asChild>
      <NavLink
        href={href}
        className="group flex flex-col gap-2 rounded-[10px] border border-border bg-background p-3 shadow-raised transition-[border-color,box-shadow] duration-fast ease-site hover:border-border-strong"
      >
        <span className="flex items-center gap-2 text-body font-medium text-foreground">
          <Glyph name="self-hosting" size={20} className="text-brand-text" />
          Self-host in one command
        </span>
        <code className="block rounded-[6px] border border-border bg-subtle px-2 py-1.5 text-body-sm text-foreground">
          <span aria-hidden="true" className="select-none text-faint">
            ${" "}
          </span>
          {command}
        </code>
        <span className="text-body-sm text-muted-foreground">In a clone of the repository.</span>
        <span className="inline-flex items-center gap-1 text-body-sm text-muted-foreground group-hover:text-brand-text">
          Self-hosting guide
          <ArrowRight aria-hidden="true" size={13} strokeWidth={1.75} />
        </span>
      </NavLink>
    </NavigationMenu.Link>
  );
}

function DevelopersPanel({ nav, status }: { nav: SiteNav["developers"]; status: ShellStatus | null }) {
  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-2 gap-3 p-3">
        <section aria-labelledby="menu-build">
          <GroupLabel id="menu-build">Build</GroupLabel>
          <ul className="flex flex-col gap-0.5">
            {nav.build.map((entry) => (
              <li key={entry.label}>
                <MenuLink entry={entry} />
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="menu-run">
          <GroupLabel id="menu-run">Run</GroupLabel>
          <ul className="flex flex-col gap-0.5">
            {nav.run.map((entry) => (
              <li key={entry.label}>
                <MenuLink
                  entry={entry}
                  icon={entry.glyph ? undefined : <GithubMark size={20} className="text-foreground" />}
                  trailing={entry.glyph === "status" && status ? <StatusDot status={status} /> : null}
                />
              </li>
            ))}
          </ul>
        </section>
      </div>
      <section aria-labelledby="menu-learn" className="flex items-center gap-1 border-t border-border bg-subtle px-3 py-2 dark:bg-muted">
        <p id="menu-learn" className="px-2.5 text-caption text-faint">
          Learn
        </p>
        <ul className="flex items-center gap-0.5">
          {nav.learn.map((entry) => (
            <li key={entry.label}>
              <CompactLink entry={entry} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
