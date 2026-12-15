'use client';

import { useSyncExternalStore } from 'react';

export type SidebarMode = 'open' | 'collapsed' | 'auto';

export const DASHBOARD_SIDEBAR_KEY = 'basefyio_dashboard_sidebar_mode';
export const PROJECT_SIDEBAR_KEY = 'basefyio_project_sidebar_mode';
const EVENT = 'basefyio-sidebar-mode';

export function readSidebarMode(key: string): SidebarMode {
  if (typeof window === 'undefined') return 'open';
  try {
    const m = localStorage.getItem(key);
    return m === 'auto' || m === 'collapsed' || m === 'open' ? m : 'open';
  } catch {
    return 'open';
  }
}

/** Stores the mode and tells every other component that shows it (the header logo follows the sidebar). */
export function writeSidebarMode(key: string, mode: SidebarMode) {
  try {
    localStorage.setItem(key, mode);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener('storage', cb);
  };
}

export function useSidebarMode(key: string): SidebarMode {
  return useSyncExternalStore(subscribe, () => readSidebarMode(key), () => 'open');
}
