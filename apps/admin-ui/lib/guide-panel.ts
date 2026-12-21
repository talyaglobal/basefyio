'use client';

import { useSyncExternalStore } from 'react';
import { AI_DOCK_MIN_VIEWPORT_PX } from '@/lib/ai-dock';

/**
 * The page guide is a panel of its own beside the AI panel (not part of it). Open for everyone by default where it
 * fits beside the page (from 1440 px, like the docked AI panel); closing it is remembered in this browser.
 */
export const GUIDE_PANEL_KEY = 'basefyio_guide_panel_open';
export const GUIDE_DOCK_VAR = '--guide-dock-w';
export const GUIDE_PANEL_PX = 380;
/** The same key as the AI panel: whichever panel is open has the width you last dragged it to. */
export const GUIDE_WIDTH_KEY = 'basefyio_ai_width';
export const GUIDE_MIN_PX = 280;
export const GUIDE_MAX_PX = 760;
/** A docked panel never takes more than this share of the viewport (35vw, the same cap as the AI panel). */
export const GUIDE_DOCK_MAX_VW = 35;

/**
 * Layout classes of the open guide, the same as the AI panel's (written out in full so Tailwind sees them): from `lg`
 * (1024 px) it docks beside the page and the page narrows by its width; below that it is a drawer over the page.
 * Position is `lg:relative` / `max-[1023px]:fixed`, never a bare `relative`, so the two cannot fight.
 * Do not write `min-[...]` here: this Tailwind setup does not generate it, so the rule would silently never apply.
 */
export const GUIDE_PANEL_OPEN_CLASSES =
  'hidden shrink-0 flex-col border-l bg-card md:flex lg:relative lg:w-[var(--guide-w)] lg:max-w-[35vw] ' +
  'max-[1023px]:fixed max-[1023px]:bottom-0 max-[1023px]:right-0 max-[1023px]:top-[var(--header-h,3.5rem)] ' +
  'max-[1023px]:z-40 max-[1023px]:w-[min(88vw,var(--guide-w))] max-[1023px]:shadow-float';

/** True when the open guide docks beside the page (from 1024 px, like the AI panel), false when it is a drawer. */
export function isGuideDocked(viewportWidthPx: number): boolean {
  return viewportWidthPx >= AI_DOCK_MIN_VIEWPORT_PX;
}

/** The width in px a docked guide really takes: its own width, capped at 35vw. */
export function dockedGuideWidthPx(widthPx: number, viewportWidthPx: number): number {
  return Math.round(Math.min(widthPx, (viewportWidthPx * GUIDE_DOCK_MAX_VW) / 100));
}

export function clampGuideWidth(px: number): number {
  const max = Math.min(GUIDE_MAX_PX, Math.max(GUIDE_MIN_PX, Math.floor(window.innerWidth * 0.5)));
  return Math.round(Math.min(max, Math.max(GUIDE_MIN_PX, px)));
}

const widthListeners = new Set<() => void>();
let widthNow: number | null = null;

function readWidth(): number {
  if (widthNow === null) {
    let w = GUIDE_PANEL_PX;
    try {
      const saved = Number(window.localStorage.getItem(GUIDE_WIDTH_KEY));
      if (Number.isFinite(saved) && saved > 0) w = saved;
    } catch {
      // No storage: the default width.
    }
    widthNow = clampGuideWidth(w);
  }
  return widthNow;
}

/** Sets the panel width (clamped); `persist` false while dragging, true on release. */
export function setGuideWidth(px: number, persist = true) {
  widthNow = clampGuideWidth(px);
  if (persist) {
    try {
      window.localStorage.setItem(GUIDE_WIDTH_KEY, String(widthNow));
    } catch {
      // Not remembered.
    }
  }
  widthListeners.forEach((l) => l());
  window.dispatchEvent(new Event(PANEL_WIDTH_EVENT));
}

export function useGuideWidth(): number {
  return useSyncExternalStore(
    (l) => {
      widthListeners.add(l);
      return () => {
        widthListeners.delete(l);
      };
    },
    readWidth,
    () => GUIDE_PANEL_PX,
  );
}

const listeners = new Set<() => void>();
let current: boolean | null = null;

function initial(): boolean {
  try {
    // The AI panel and the guide share one slot: an AI panel the user left open wins.
    if (window.localStorage.getItem('basefyio_ai_open') === 'true') return false;
    const saved = window.localStorage.getItem(GUIDE_PANEL_KEY);
    if (saved === 'true') return true;
    if (saved === 'false') return false;
  } catch {
    // No storage: fall through to the default.
  }
  return window.innerWidth >= 1440;
}

/** Whether the guide is open right now (read once at start by the AI panel, to leave the slot to it). */
export function guidePanelOpenNow(): boolean {
  return read();
}

export const GUIDE_OPENED_EVENT = 'basefyio:guide-opened';
export const PANEL_WIDTH_EVENT = 'basefyio:panel-width';

/** The AI panel opened: the guide gives the slot up. */
export function closeGuidePanel() {
  if (read()) setGuidePanelOpen(false);
}

function read(): boolean {
  if (current === null) current = initial();
  return current;
}

export function setGuidePanelOpen(next: boolean) {
  current = next;
  try {
    window.localStorage.setItem(GUIDE_PANEL_KEY, String(next));
  } catch {
    // Private mode or a full quota: the choice is not remembered.
  }
  listeners.forEach((l) => l());
  // The guide and the AI panel share one slot: opening the guide closes the AI panel.
  if (next) window.dispatchEvent(new Event(GUIDE_OPENED_EVENT));
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** [open, setOpen]. The server render says "closed", so the markup matches; the client reads the real value. */
export function useGuidePanelOpen(): [boolean, (next: boolean) => void] {
  const open = useSyncExternalStore(subscribe, read, () => false);
  return [open, setGuidePanelOpen];
}
