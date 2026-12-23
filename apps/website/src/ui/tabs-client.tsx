"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { cx } from "./cx";
import pill from "./pill.module.css";
import styles from "./tabs.module.css";

export interface TabItem {
  /** Stable key, unique within the Tabs. */
  id: string;
  label: string;
  /** With syncKey: what the choice is remembered by. The same in every language, unlike the label. */
  syncId?: string;
  /** Rendered on the server and passed in; inactive panels stay in the HTML, hidden. */
  content: ReactNode;
  /** variant "strip" only: shown at the right end of the strip while this tab is selected (language, copy). */
  aside?: ReactNode;
}

/**
 * underline: a 2px cobalt rule under the selected tab on the list's hairline (docs, examples).
 * pill:      a segmented track; the selected tab is a raised pill (product views, the hero window).
 * strip:     underline tabs laid out as a 40px window strip, for the top of a Window (file tabs).
 */
export type TabsVariant = "underline" | "pill" | "strip";

export interface TabsProps {
  /** Names the tab list for screen readers: "Examples", "Install with". */
  label: string;
  items: TabItem[];
  /** The id of the tab selected first. Defaults to the first. */
  defaultId?: string;
  /**
   * Remember the choice under this name: every Tabs with the same syncKey on the page follows it,
   * and the next visit starts on it (matched by the items' syncId, e.g. "Python"). Without it nothing is remembered.
   */
  syncKey?: string;
  /** Default "underline". */
  variant?: TabsVariant;
  /** variant "pill": "page" (default) on the page ground, "stage" on the cobalt stage. */
  tone?: "page" | "stage";
  /**
   * variant "pill": move to the next tab every this many milliseconds, with a progress line in the
   * selected pill. It pauses while the pointer is over the tabs or focus is inside them, stops for
   * good once the reader picks a tab, and does not run under reduced motion (the line is hidden
   * and nothing advances).
   */
  autoAdvance?: number;
  /**
   * variant "pill": previous and next buttons at the ends of the list (the slider's arrows). They
   * wrap around, and like a picked tab they stop the auto-advance. The tab list stays the
   * keyboard and screen-reader way in; the buttons are named by ui.tabs.previous and ui.tabs.next.
   */
  arrows?: boolean;
  /** Classes for the tab list (its alignment, a margin), or for the whole strip. */
  listClassName?: string;
  /** Classes for every panel. Default: 16px above (underline), 24px (pill), none (strip). */
  panelClassName?: string;
  className?: string;
}

const SYNC_EVENT = "bf-tabs-sync";
const storageName = (key: string) => `bf-tabs:${key}`;

const arrowClass = (stage: boolean) =>
  cx(
    "inline-flex size-9 shrink-0 items-center justify-center rounded-[6px] transition-colors duration-fast ease-site",
    stage ? "text-stage-muted hover:bg-stage-chip hover:text-stage-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
  );

const PANEL_SPACE: Record<TabsVariant, string> = { underline: "pt-4", pill: "pt-6", strip: "" };

/** The browser half of Tabs (tabs.tsx), which gives it the words. */
export function TabsClient({
  label,
  items,
  defaultId,
  syncKey,
  variant = "underline",
  tone = "page",
  autoAdvance,
  arrows = false,
  listClassName,
  panelClassName,
  className,
  arrowLabels,
  listLanguage,
}: TabsProps & { arrowLabels?: { previous: string; next: string }; listLanguage?: TextLanguage }) {
  const base = useId();
  const [selected, setSelected] = useState<string>(defaultId ?? items[0]?.id ?? "");
  // Auto-advance runs until the reader takes over.
  const [auto, setAuto] = useState(Boolean(autoAdvance && variant === "pill" && items.length > 1));

  // Follow the remembered choice, and the other tab lists of the same key on this page.
  useEffect(() => {
    if (!syncKey) return;
    const pick = (wanted: string | null) => {
      const match = wanted ? items.find((item) => item.syncId === wanted) : undefined;
      if (match) setSelected(match.id);
    };
    try {
      pick(window.localStorage.getItem(storageName(syncKey)));
    } catch {
      // storage blocked: keep the default
    }
    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; id: string }>).detail;
      if (detail?.key === syncKey) pick(detail.id);
    };
    window.addEventListener(SYNC_EVENT, onSync);
    return () => window.removeEventListener(SYNC_EVENT, onSync);
  }, [syncKey, items]);

  function choose(id: string) {
    setAuto(false);
    setSelected(id);
    const item = items.find((i) => i.id === id);
    if (!syncKey || !item?.syncId) return;
    try {
      window.localStorage.setItem(storageName(syncKey), item.syncId);
    } catch {
      // storage blocked: the choice still applies on this page
    }
    window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { key: syncKey, id: item.syncId } }));
  }
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const moved = useRef(false);
  // An unknown defaultId would leave no tab selected and none reachable with Tab: fall back to the first.
  const current = items.some((item) => item.id === selected) ? selected : (items[0]?.id ?? "");
  const currentIndex = items.findIndex((item) => item.id === current);

  // A long list scrolls sideways: keep the selected tab in view (not on first paint, never the page itself).
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    const list = listRef.current;
    const tab = tabRefs.current[currentIndex];
    if (!list || !tab || list.scrollWidth <= list.clientWidth) return;
    const l = list.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollBy({ left: t.left - l.left - (l.width - t.width) / 2, behavior: smooth ? "smooth" : "auto" });
  }, [currentIndex]);

  function step(by: number) {
    choose(items[(currentIndex + by + items.length) % items.length].id);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    let next = currentIndex;
    if (event.key === "ArrowRight") next = (currentIndex + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (currentIndex - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    choose(items[next].id);
    tabRefs.current[next]?.focus();
  }

  // The progress line's animation ends after autoAdvance ms of unpaused time: then move on.
  function advance() {
    if (!auto) return;
    setSelected(items[(currentIndex + 1) % items.length].id);
  }

  const stage = tone === "stage";
  const aside = variant === "strip" ? items[currentIndex]?.aside : undefined;

  const list = (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      {...listLanguage}
      onKeyDown={onKeyDown}
      className={cx(
        variant === "underline" && "flex gap-4 overflow-x-auto border-b border-border",
        variant === "pill" &&
          cx(pill.pill, "inline-flex max-w-full gap-1 self-start overflow-x-auto p-1", stage ? "bg-stage-chip" : "bg-muted"),
        variant === "strip" && "flex min-w-0 flex-1 gap-4 self-stretch overflow-x-auto",
        variant === "pill" && arrows && "min-w-0",
        variant !== "strip" && !(variant === "pill" && arrows) && listClassName,
      )}
    >
      {items.map((item, i) => {
        const isSelected = item.id === current;
        return (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${item.id}`}
            aria-controls={`${base}-panel-${item.id}`}
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => choose(item.id)}
            className={cx(
              "whitespace-nowrap font-medium transition-[color,background-color,border-color,box-shadow] duration-fast ease-site",
              variant === "pill"
                ? cx(
                    cx(pill.pill, "relative h-8 shrink-0 px-3.5 text-body"),
                    // The track's 4px padding leaves room for the ring outside the pill.
                    "focus-visible:outline-offset-0",
                    isSelected
                      ? stage
                        ? "bg-stage-foreground text-stage shadow-raised"
                        : "bg-background text-foreground shadow-raised"
                      : stage
                        ? "text-stage-muted hover:text-stage-foreground"
                        : "text-muted-foreground hover:text-foreground",
                  )
                : cx(
                    // The list scrolls sideways, which clips anything drawn outside it: draw the ring inside.
                    "rounded-t-[4px] border-b-2 px-1 focus-visible:outline-offset-[-2px]",
                    variant === "strip" ? "h-full text-body-sm" : "h-control-lg text-body",
                    isSelected
                      ? "border-link text-foreground"
                      : "border-transparent text-muted-foreground hover:border-border-strong hover:text-foreground",
                  ),
            )}
          >
            {item.label}
            {variant === "pill" && auto && isSelected ? (
              <span
                key={`${item.id}-progress`}
                aria-hidden="true"
                onAnimationEnd={advance}
                style={{ "--tab-duration": `${autoAdvance}ms` } as CSSProperties}
                className={cx(styles.progress, "absolute inset-x-3.5 bottom-1 h-0.5 rounded-[1px]", stage ? "bg-stage" : "bg-brand")}
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className={cx("flex min-w-0 flex-col", styles.root, className)}>
      {variant === "strip" ? (
        <div className={cx("flex h-10 shrink-0 items-stretch gap-3 border-b border-border bg-subtle pl-4 pr-2", listClassName)}>
          {list}
          {aside ? <div className="flex shrink-0 items-center gap-1">{aside}</div> : null}
        </div>
      ) : variant === "pill" && arrows && items.length > 1 ? (
        <div className={cx("flex min-w-0 items-center justify-center gap-2", listClassName)}>
          <button type="button" aria-label={arrowLabels?.previous} onClick={() => step(-1)} className={arrowClass(stage)}>
            <ChevronLeft aria-hidden="true" size={18} strokeWidth={1.75} />
          </button>
          {list}
          <button type="button" aria-label={arrowLabels?.next} onClick={() => step(1)} className={arrowClass(stage)}>
            <ChevronRight aria-hidden="true" size={18} strokeWidth={1.75} />
          </button>
        </div>
      ) : (
        list
      )}
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${base}-panel-${item.id}`}
          aria-labelledby={`${base}-tab-${item.id}`}
          hidden={item.id !== current}
          tabIndex={0}
          className={cx(
            "min-w-0",
            panelClassName ?? PANEL_SPACE[variant],
            variant === "strip" && "focus-visible:outline-offset-[-2px]",
          )}
        >
          {item.content}
        </div>
      ))}
    </div>
  );
}
