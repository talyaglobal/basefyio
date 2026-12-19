/**
 * Edit conflicts on `PATCH /projects/:id` (feedback #73). The settings form sends only the fields the user changed;
 * with a stale tab open, the last save used to win silently. A client may now add `base`, the values the form was
 * loaded with. A field it sends whose current value differs from its base was changed by someone else since: the save
 * is refused with 409 and the message names the fields. No `base` keeps the old behaviour (SDK and CLI callers).
 */

export type UpdatableField = 'name' | 'description' | 'folderId' | 'tags';

export interface ProjectUpdateInput {
  name?: string;
  description?: string | null;
  folderId?: string | null;
  tags?: string[];
}

export interface ProjectUpdateBase {
  name?: string;
  description?: string | null;
  folderId?: string | null;
  tags?: string[];
}

export interface CurrentProjectValues {
  name: string;
  description: string | null;
  folderId: string | null;
  tags: string[];
}

const LABELS: Record<UpdatableField, string> = {
  name: 'name',
  description: 'description',
  folderId: 'folder',
  tags: 'tags',
};

const FIELDS: UpdatableField[] = ['name', 'description', 'folderId', 'tags'];

/** One comparable form per field: trimmed name, empty description = none, tag ids sorted and unique. */
function normalise(field: UpdatableField, value: unknown): string {
  switch (field) {
    case 'name':
      return typeof value === 'string' ? value.trim() : '';
    case 'description':
      return typeof value === 'string' ? value : '';
    case 'folderId':
      return typeof value === 'string' && value ? value : '';
    case 'tags':
      return Array.isArray(value) ? [...new Set(value.filter((t) => typeof t === 'string'))].sort().join(',') : '';
  }
}

/** Fields the client sent that someone else changed after the client loaded them. */
export function conflictingFields(
  sent: ProjectUpdateInput,
  base: ProjectUpdateBase | undefined,
  current: CurrentProjectValues,
): UpdatableField[] {
  if (!base || typeof base !== 'object') return [];
  return FIELDS.filter((f) => {
    if (sent[f] === undefined || !(f in base)) return false;
    const now = normalise(f, current[f]);
    // Already at the value this save wants: nothing to lose.
    return now !== normalise(f, base[f]) && now !== normalise(f, sent[f]);
  });
}

export function conflictMessage(fields: UpdatableField[]): string {
  const names = fields.map((f) => LABELS[f]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `The project ${list} ${names.length > 1 ? 'were' : 'was'} changed in another tab or by someone else since you opened this page. Refresh to see the latest values, then save again.`;
}
