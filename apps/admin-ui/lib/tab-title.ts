// The open project's name, shared with the dashboard layout so the browser tab reads
// "Tables · My project | basefyio" instead of one name for every project.
import { useSyncExternalStore } from 'react';

let projectName: string | null = null;
const listeners = new Set<() => void>();

export function setTabProjectName(name: string | null) {
  if (projectName === name) return;
  projectName = name;
  listeners.forEach((l) => l());
}

let orgName: string | null = null;

/** The open organization's name, set by the organization layout (feedback #87). */
export function setTabOrgName(name: string | null) {
  if (orgName === name) return;
  orgName = name;
  listeners.forEach((l) => l());
}

export function useTabOrgName(): string | null {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => orgName,
    () => null,
  );
}

export function useTabProjectName(): string | null {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => projectName,
    () => null,
  );
}
