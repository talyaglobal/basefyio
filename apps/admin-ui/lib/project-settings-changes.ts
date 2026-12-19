import type { Project } from '@/lib/types';

export function tagIdsFromProject(project: Project): string[] {
  return (project.tags ?? []).map((a) => a.tag.id);
}

/** The fields whose form value differs from the project as this tab loaded it. */
export function changedSettings(
  project: Project,
  next: { name: string; description: string | null; folderId: string | null; tagIds: string[] },
) {
  const changes: { name?: string; description?: string | null; folderId?: string | null; tags?: string[] } = {};
  if (next.name !== project.name) changes.name = next.name;
  if (next.description !== (project.description ?? null)) changes.description = next.description;
  if (next.folderId !== (project.folderId ?? null)) changes.folderId = next.folderId;
  const before = tagIdsFromProject(project);
  if (next.tagIds.length !== before.length || next.tagIds.some((id) => !before.includes(id))) {
    changes.tags = next.tagIds;
  }
  return changes;
}

/** What this tab loaded for each field in `changes`, so the server can tell another tab or member got there first (#73). */
export function baseFor(project: Project, changes: ReturnType<typeof changedSettings>) {
  const base: { name?: string; description?: string | null; folderId?: string | null; tags?: string[] } = {};
  if (changes.name !== undefined) base.name = project.name;
  if (changes.description !== undefined) base.description = project.description ?? null;
  if (changes.folderId !== undefined) base.folderId = project.folderId ?? null;
  if (changes.tags !== undefined) base.tags = tagIdsFromProject(project);
  return base;
}
