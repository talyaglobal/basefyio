import { BadRequestException } from '@nestjs/common';
import type { DataChangeEvent } from './realtime-data.types';

/**
 * Server-side row filters for a realtime stream (#432).
 *
 * `filter=<column>=<op>.<value>` on the stream narrows its data changes to the
 * rows whose column matches, before any policy check, so a subscriber of a
 * large table receives only its own rows instead of filtering on the client.
 * Operators: `eq`, `neq`, `in.(a,b,c)`. The parameter may be repeated; every
 * filter must match. A filter narrows only: row-level security still decides
 * what a subscriber may see.
 *
 * The row checked is `new` (INSERT, UPDATE) or `old` (DELETE). A collection
 * document is matched on its top-level field, or on the field of its `data`.
 * A row that does not carry the column does not match.
 */
export interface RowFilter {
  column: string;
  op: 'eq' | 'neq' | 'in';
  values: string[];
}

const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const MAX_FILTERS = 4;
const MAX_IN_VALUES = 100;
const MAX_FILTER_LENGTH = 2048;

export function parseRowFilters(raw: unknown): RowFilter[] {
  if (raw === undefined || raw === null || raw === '') return [];
  const list = (Array.isArray(raw) ? raw : [raw]).map((r) => String(r));
  if (list.length > MAX_FILTERS) {
    throw new BadRequestException(`At most ${MAX_FILTERS} filter parameters`);
  }
  return list.map(parseOne);
}

function parseOne(text: string): RowFilter {
  const bad = () =>
    new BadRequestException(
      `Invalid filter "${text.slice(0, 80)}". Use filter=<column>=eq.<value>, neq.<value> or in.(<a>,<b>)`,
    );
  if (text.length > MAX_FILTER_LENGTH) throw bad();
  const eq = text.indexOf('=');
  if (eq <= 0) throw bad();
  const column = text.slice(0, eq).trim();
  const rest = text.slice(eq + 1);
  const dot = rest.indexOf('.');
  if (!COLUMN_RE.test(column) || dot <= 0) throw bad();
  const op = rest.slice(0, dot);
  const value = rest.slice(dot + 1);
  if (op === 'eq' || op === 'neq') return { column, op, values: [value] };
  if (op === 'in') {
    if (!value.startsWith('(') || !value.endsWith(')')) throw bad();
    const values = value
      .slice(1, -1)
      .split(',')
      .map((v) => v.trim().replace(/^"(.*)"$/, '$1'));
    if (values.length === 0 || values.length > MAX_IN_VALUES) throw bad();
    return { column, op, values };
  }
  throw bad();
}

function cell(row: Record<string, unknown>, column: string): unknown {
  if (column in row) return row[column];
  const data = row.data;
  if (data && typeof data === 'object' && !Array.isArray(data) && column in (data as object)) {
    return (data as Record<string, unknown>)[column];
  }
  return undefined;
}

function asText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Whether a data change passes every filter. No filters: always. */
export function eventMatchesFilters(event: DataChangeEvent, filters: RowFilter[] | undefined): boolean {
  if (!filters || filters.length === 0) return true;
  const row = (event.type === 'DELETE' ? event.old : event.new) ?? null;
  if (!row) return false;
  return filters.every((f) => {
    const v = asText(cell(row, f.column));
    if (f.op === 'neq') return v !== null && v !== f.values[0];
    if (v === null) return false;
    return f.values.includes(v);
  });
}
