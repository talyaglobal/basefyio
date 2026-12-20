'use client';

import { useSyncExternalStore } from 'react';

/**
 * The page guide is a panel of its own beside the AI panel (not part of it). Open for everyone by default where it
 * fits beside the page (from 1440 px, like the docked AI panel); closing it is remembered in this browser.
 */
export const GUIDE_PANEL_KEY = 'basefyio_guide_panel_open';
export const GUIDE_DOCK_VAR = '--guide-dock-w';
export const GUIDE_PANEL_PX = 320;

const listeners = new Set<() => void>();
let current: boolean | null = null;

function initial(): boolean {
  try {
    const saved = window.localStorage.getItem(GUIDE_PANEL_KEY);
    if (saved === 'true') return true;
    if (saved === 'false') return false;
  } catch {
    // No storage: fall through to the default.
  }
  return window.innerWidth >= 1440;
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
