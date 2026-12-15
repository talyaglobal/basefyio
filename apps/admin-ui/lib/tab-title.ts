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

export function useTabProjectName(): string | null {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => projectName,
    () => null,
  );
}
