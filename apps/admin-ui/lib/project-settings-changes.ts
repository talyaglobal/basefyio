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

/**
 * Live updates versus an unsaved form (#626). The form keeps `loaded`, the project as the form last
 * took it over; a live refresh (another tab, another member) must never overwrite a field the user
 * has edited. A field the user did not touch follows the new project at once; an edited field keeps
 * the draft, and when the other side changed it to something else the form shows "changed elsewhere"
 * with keep mine / use new. The save still sends `loaded`'s value of an edited field as its base, so
 * the server keeps refusing a real conflict with 409 until the user has chosen.
 */
export type SettingsField = 'name' | 'description' | 'folderId' | 'tags';

export interface SettingsDraft {
  name: string;
  description: string;
  folderId: string | null;
  tagIds: string[];
}

export function draftFromProject(project: Project): SettingsDraft {
  return {
    name: project.name,
    description: project.description ?? '',
    folderId: project.folderId ?? null,
    tagIds: tagIdsFromProject(project),
  };
}

/** The draft in the shape `changedSettings` compares (name trimmed, a blank description is null). */
export function draftToNext(draft: SettingsDraft) {
  return {
    name: draft.name.trim(),
    description: draft.description.trim() === '' ? null : draft.description,
    folderId: draft.folderId,
    tagIds: draft.tagIds,
  };
}

const ALL_FIELDS: SettingsField[] = ['name', 'description', 'folderId', 'tags'];

function fieldsOf(changes: ReturnType<typeof changedSettings>): SettingsField[] {
  return ALL_FIELDS.filter((f) => f in changes);
}

/** Fields the project now holds differently from what the form loaded. */
export function remoteChangedFields(loaded: Project, project: Project): SettingsField[] {
  return fieldsOf(changedSettings(loaded, draftToNext(draftFromProject(project))));
}

function takeLoaded(into: Project, from: Project, fields: SettingsField[]): Project {
  const next = { ...into } as Project;
  if (fields.includes('name')) next.name = from.name;
  if (fields.includes('description')) next.description = from.description;
  if (fields.includes('folderId')) next.folderId = from.folderId;
  if (fields.includes('tags')) next.tags = from.tags;
  return next;
}

function takeDraft(into: SettingsDraft, project: Project, fields: SettingsField[]): SettingsDraft {
  const theirs = draftFromProject(project);
  const next = { ...into };
  if (fields.includes('name')) next.name = theirs.name;
  if (fields.includes('description')) next.description = theirs.description;
  if (fields.includes('folderId')) next.folderId = theirs.folderId;
  if (fields.includes('tags')) next.tagIds = theirs.tagIds;
  return next;
}

/** A new project arrived: untouched fields follow it, edited ones keep the draft (see above). */
export function syncWithProject(
  loaded: Project,
  project: Project,
  draft: SettingsDraft,
): { loaded: Project; draft: SettingsDraft } {
  const edited = fieldsOf(changedSettings(loaded, draftToNext(draft)));
  const untouched = ALL_FIELDS.filter((f) => !edited.includes(f));
  // Edited, and the project now says something else than the draft: the user must choose.
  const clashing = fieldsOf(changedSettings(project, draftToNext(draft))).filter((f) => edited.includes(f));
  // Every other field's base is the project's own value; a clashing field keeps the old base.
  return {
    loaded: takeLoaded(project, loaded, clashing),
    draft: takeDraft(draft, project, untouched),
  };
}

/** "Keep mine": the draft stays and the project's values become the base, so saving overwrites them knowingly. */
export function keepMine(loaded: Project, project: Project, fields: SettingsField[]): Project {
  return takeLoaded(loaded, project, fields);
}

/** "Use new": the project's values replace both the draft and the base. */
export function takeNewValues(
  loaded: Project,
  project: Project,
  draft: SettingsDraft,
  fields: SettingsField[],
): { loaded: Project; draft: SettingsDraft } {
  return { loaded: takeLoaded(loaded, project, fields), draft: takeDraft(draft, project, fields) };
}

const FIELD_LABELS: Record<SettingsField, string> = {
  name: 'name',
  description: 'description',
  folderId: 'folder',
  tags: 'tags',
};

export function describeFields(fields: SettingsField[]): string {
  return fields.map((f) => FIELD_LABELS[f]).join(', ');
}
