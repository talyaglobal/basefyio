/**
 * Filter and sort ASTs as SQL over data_engine.records, with the meaning they have on MongoDB: a path that crosses an
 * array matches when any element does, a comparison matches only values of the same type, and "not equal" also matches
 * records without the field.
 *
 * Values are always bound parameters. Paths come from assertSafePath (identifiers and dots only), which is checked
 * here again because they are written into the statement.
 */

import { QueryValidationError } from '../../interfaces/data-engine';
import type { FieldFilter, Filter, SortClause } from '../../interfaces/query';
import { assertSafePath } from '../../query/filter-object';

const isoTime = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** Envelope fields as the caller sees them: `value` for filters, `sort` for ORDER BY. */
const ENVELOPE: Record<string, { value: string; sort: string }> = {
  _id: { value: 'id::text', sort: 'id' },
  _entity: { value: 'entity', sort: 'entity' },
  _projectId: { value: 'project_id', sort: 'project_id' },
  _schemaVersion: { value: 'schema_version', sort: 'schema_version' },
  _version: { value: 'version', sort: 'version' },
  _lastEventId: { value: 'last_event_id', sort: 'last_event_id' },
  _eventSequence: { value: 'event_sequence', sort: 'event_sequence' },
  _status: { value: 'status', sort: 'status' },
  _createdAt: { value: isoTime('created_at'), sort: 'created_at' },
  _updatedAt: { value: isoTime('updated_at'), sort: 'updated_at' },
  _createdBy: { value: "coalesce(created_by, '')", sort: 'created_by' },
  _deletedAt: { value: isoTime('deleted_at'), sort: 'deleted_at' },
};

interface Target {
  /** The jsonb the path is looked up in. */
  doc: string;
  /** The path as a jsonpath, e.g. `$."customer"."city"`. Lax mode steps into arrays by itself. */
  jsonPath: string;
  /** The value at the path when no array lies on the way. */
  value: string;
}

function envelopeOf(path: string): { value: string; sort: string } | undefined {
  return Object.prototype.hasOwnProperty.call(ENVELOPE, path) ? ENVELOPE[path] : undefined;
}

function target(rawPath: string): Target {
  assertSafePath(rawPath, 'filter');
  const path = rawPath.replace(/\[\]/g, '');
  const envelope = envelopeOf(path);
  const doc = envelope ? `jsonb_build_object('${path}', ${envelope.value})` : 'data';
  const segments = path.split('.');
  return {
    doc,
    jsonPath: `$.${segments.map((s) => `"${s}"`).join('.')}`,
    value: `${doc} #> '{${segments.join(',')}}'`,
  };
}

const isScalar = (v: unknown) => v === null || typeof v !== 'object';

/** The field equals one of the values, or is an array that holds one. */
function anyOf(t: Target, values: unknown[], params: unknown[]): string {
  if (values.length === 0) return 'FALSE';
  const parts: string[] = [];
  const scalars = values.filter(isScalar);
  if (scalars.length > 0) {
    params.push(JSON.stringify({ v: scalars }));
    parts.push(`jsonb_path_exists(${t.doc}, '${t.jsonPath} ? (@ == $v[*])', $${params.length}::jsonb)`);
  }
  // A missing field equals null.
  if (scalars.includes(null)) parts.push(`NOT jsonb_path_exists(${t.doc}, '${t.jsonPath}')`);
  for (const v of values) {
    if (isScalar(v)) continue;
    params.push(JSON.stringify(v));
    const p = `$${params.length}::jsonb`;
    parts.push(`coalesce(${t.value} = ${p}, FALSE)`);
    parts.push(`EXISTS (SELECT 1 FROM jsonb_path_query(${t.doc}, '${t.jsonPath}[*]') AS e(v) WHERE e.v = ${p})`);
  }
  return `(${parts.join(' OR ')})`;
}

function text(t: Target, condition: (placeholder: string) => string, value: unknown, params: unknown[]): string {
  params.push(String(value));
  return `EXISTS (SELECT 1 FROM jsonb_path_query(${t.doc}, '${t.jsonPath} ? (@.type() == "string")') AS e(v) WHERE (e.v #>> '{}') ${condition(`$${params.length}`)})`;
}

const COMPARISON: Record<string, string> = { gt: '>', gte: '>=', lt: '<', lte: '<=' };

function fieldToSql(f: FieldFilter, params: unknown[]): string {
  const t = target(f.path.path);
  const v = f.value as unknown;
  const list = Array.isArray(v) ? v : [v];
  switch (f.operator) {
    case 'eq':
    case 'contains':
      return anyOf(t, [v], params);
    case 'neq':
      return `NOT ${anyOf(t, [v], params)}`;
    case 'in':
    case 'containsAny':
      return anyOf(t, list, params);
    case 'nin':
      return `NOT ${anyOf(t, list, params)}`;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      if (!isScalar(v)) {
        throw new QueryValidationError(`"${f.path.path}" can only be compared with a number, a text or true/false`);
      }
      params.push(JSON.stringify({ v }));
      return `jsonb_path_exists(${t.doc}, '${t.jsonPath} ? (@ ${COMPARISON[f.operator]} $v)', $${params.length}::jsonb)`;
    case 'exists':
      return `${v === false ? 'NOT ' : ''}jsonb_path_exists(${t.doc}, '${t.jsonPath}')`;
    case 'regex':
      return text(t, (p) => `~ ${p}`, v, params);
    case 'iregex':
      return text(t, (p) => `~* ${p}`, v, params);
    // The backslash is an ordinary character, as in the other providers.
    case 'like':
      return text(t, (p) => `LIKE ${p} ESCAPE ''`, v, params);
    case 'ilike':
      return text(t, (p) => `ILIKE ${p} ESCAPE ''`, v, params);
    default:
      throw new QueryValidationError(`Unsupported filter operator "${f.operator}"`);
  }
}

/** The condition for `filter`; its values are appended to `params`, whose length numbers the placeholders. */
export function filterToSql(filter: Filter, params: unknown[]): string {
  switch (filter.type) {
    case 'field':
      return fieldToSql(filter, params);
    case 'and':
    case 'or':
      return `(${filter.conditions.map((c) => filterToSql(c, params)).join(filter.type === 'and' ? ' AND ' : ' OR ')})`;
    case 'not':
      return `NOT (${filterToSql(filter.condition, params)})`;
    default:
      throw new QueryValidationError('Unsupported filter node');
  }
}

/** One ORDER BY term. A data field sorts as JSON, so numbers sort as numbers; records without it come last. */
export function sortToSql(sort: SortClause): string {
  assertSafePath(sort.path.path, 'sort');
  const path = sort.path.path.replace(/\[\]/g, '');
  const by = envelopeOf(path)?.sort ?? `NULLIF(data #> '{${path.split('.').join(',')}}', 'null'::jsonb)`;
  return `${by} ${sort.direction === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`;
}
