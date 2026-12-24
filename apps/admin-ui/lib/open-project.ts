// The open project, shared with the header above it. The project pages load it once (ProjectShell);
// the header sits outside their provider and reads it here, so there is no second request.
import { useSyncExternalStore } from 'react';
import type { Project } from './types';

let openProject: Project | null = null;
const listeners = new Set<() => void>();

export function setOpenProject(project: Project | null) {
  if (openProject === project) return;
  openProject = project;
  listeners.forEach((l) => l());
}

export function useOpenProject(): Project | null {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => openProject,
    () => null,
  );
}

/** The branch a project page works on: a preview branch by its name, else the main one. */
export function openBranch(project: Pick<Project, 'previewBranch' | 'branchName'>): { name: string; preview: boolean } {
  const name = project.previewBranch?.branchName ?? project.branchName ?? null;
  return { name: name ?? 'main', preview: name !== null };
}
