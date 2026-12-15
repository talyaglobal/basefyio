"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";

export interface TabItem {
  /** Stable key, unique within the Tabs. */
  id: string;
  label: string;
  /** Rendered on the server and passed in; inactive panels stay in the HTML, hidden. */
  content: ReactNode;
}

export interface TabsProps {
  /** Names the tab list for screen readers: "Examples", "Install with". */
  label: string;
  items: TabItem[];
  /** The id of the tab selected first. Defaults to the first. */
  defaultId?: string;
  /**
   * Remember the choice under this name: every Tabs with the same syncKey on the page follows it,
   * and the next visit starts on it (matched by label, e.g. "Python"). Without it nothing is remembered.
   */
  syncKey?: string;
  className?: string;
}

/**
 * WAI-ARIA tabs with automatic activation: Left and Right move and select (wrapping), Home and
 * End jump to the ends, Tab moves into the panel. The selected tab has a 2px cobalt rule under
 * it on the hairline of the list. All panels are server-rendered; the inactive ones are hidden.
 */
const SYNC_EVENT = "bf-tabs-sync";
const storageName = (key: string) => `bf-tabs:${key}`;

export function Tabs({ label, items, defaultId, syncKey, className }: TabsProps) {
  const base = useId();
  const [selected, setSelected] = useState<string>(defaultId ?? items[0]?.id ?? "");

  // Follow the remembered choice, and the other tab lists of the same key on this page.
  useEffect(() => {
    if (!syncKey) return;
    const pick = (wanted: string | null) => {
      const match = wanted ? items.find((item) => item.label === wanted) : undefined;
      if (match) setSelected(match.id);
    };
    try {
      pick(window.localStorage.getItem(storageName(syncKey)));
    } catch {
      // storage blocked: keep the default
    }
    const onSync = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; label: string }>).detail;
      if (detail?.key === syncKey) pick(detail.label);
    };
    window.addEventListener(SYNC_EVENT, onSync);
    return () => window.removeEventListener(SYNC_EVENT, onSync);
  }, [syncKey, items]);

  function choose(id: string) {
    setSelected(id);
    const item = items.find((i) => i.id === id);
    if (!syncKey || !item) return;
    try {
      window.localStorage.setItem(storageName(syncKey), item.label);
    } catch {
      // storage blocked: the choice still applies on this page
    }
    window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { key: syncKey, label: item.label } }));
  }
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // An unknown defaultId would leave no tab selected and none reachable with Tab: fall back to the first.
  const current = items.some((item) => item.id === selected) ? selected : (items[0]?.id ?? "");

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.findIndex((item) => item.id === current);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    choose(items[next].id);
    tabRefs.current[next]?.focus();
  }

  return (
    <div className={cx("flex min-w-0 flex-col", className)}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex gap-4 overflow-x-auto border-b border-border"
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
                "h-control-lg whitespace-nowrap rounded-t-[4px] border-b-2 px-1 text-body font-medium transition-colors duration-fast",
                // The list scrolls sideways, which clips anything drawn outside it: draw the ring inside.
                "focus-visible:outline-offset-[-2px]",
                isSelected
                  ? "border-link text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border-strong hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${base}-panel-${item.id}`}
          aria-labelledby={`${base}-tab-${item.id}`}
          hidden={item.id !== current}
          tabIndex={0}
          className="pt-4"
        >
          {item.content}
        </div>
      ))}
    </div>
  );
}
