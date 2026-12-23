/**
 * Edit conflicts on `PATCH /projects/:id` (feedback #73). The settings form sends only the fields the user changed;
 * with a stale tab open, the last save used to win silently. A client may now add `base`, the values the form was
 * loaded with. A field it sends whose current value differs from its base was changed by someone else since: the save
 * is refused with 409 and the message names the fields. No `base` keeps the old behaviour (SDK and CLI callers).
 */

import { BadRequestException, ConflictException } from '@nestjs/common';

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

/**
 * Whole-record check (#590): the project's `updatedAt` the client loaded, sent as the `updatedAt` body field,
 * an `If-Match` header (the bare value, a quoted one or a weak ETag of it) or `If-Unmodified-Since`
 * (an HTTP date, whole seconds). A newer `updatedAt` on the server means someone saved in between: 409.
 * Without any of them the save goes through as before.
 */
export interface UpdatePrecondition {
  /** Exact `updatedAt` the client loaded. */
  version?: Date;
  /** The project must not have changed after this moment (second precision). */
  unmodifiedSince?: Date;
}

function parseDate(raw: string, what: string): Date {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`${what} must be a date: use the project's updatedAt value`);
  return d;
}

export function parseUpdatePrecondition(input: {
  bodyUpdatedAt?: unknown;
  ifMatch?: string;
  ifUnmodifiedSince?: string;
}): UpdatePrecondition {
  const out: UpdatePrecondition = {};
  let version: string | undefined;
  let source = 'updatedAt';
  if (typeof input.ifMatch === 'string' && input.ifMatch.trim() && input.ifMatch.trim() !== '*') {
    version = input.ifMatch.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
    source = 'If-Match';
  } else if (input.bodyUpdatedAt !== undefined && input.bodyUpdatedAt !== null && input.bodyUpdatedAt !== '') {
    if (typeof input.bodyUpdatedAt !== 'string') throw new BadRequestException('updatedAt must be a string');
    version = input.bodyUpdatedAt;
  }
  if (version !== undefined) out.version = parseDate(version, source);
  if (typeof input.ifUnmodifiedSince === 'string' && input.ifUnmodifiedSince.trim()) {
    out.unmodifiedSince = parseDate(input.ifUnmodifiedSince.trim(), 'If-Unmodified-Since');
  }
  return out;
}

/** True when the project changed after the version the client holds. */
export function isStaleVersion(current: Date, pre: UpdatePrecondition): boolean {
  if (pre.version && current.getTime() !== pre.version.getTime()) return true;
  if (pre.unmodifiedSince && Math.floor(current.getTime() / 1000) > Math.floor(pre.unmodifiedSince.getTime() / 1000)) return true;
  return false;
}

export const STALE_VERSION_MESSAGE =
  'The project was changed by someone else since you loaded it. Reload to see the latest values, then save again.';

export function staleVersionError(current: Date): ConflictException {
  return new ConflictException({
    code: 'PROJECT_STALE_VERSION',
    updatedAt: current.toISOString(),
    message: STALE_VERSION_MESSAGE,
  });
}
