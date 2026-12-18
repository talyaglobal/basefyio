/**
 * The table pick on the migration screen: grouping, filtering, select-all
 * states, the foreign keys a pick would cut, and what the pick will create.
 */
import type { SourceTableInfo } from './types';

export const tableKey = (t: Pick<SourceTableInfo, 'schema' | 'name'>) => `${t.schema}.${t.name}`;

export interface SchemaGroup {
  schema: string;
  tables: SourceTableInfo[];
}

/** Tables by schema (in first-seen order), keeping those whose name matches the filter. */
export function groupTablesBySchema(tables: readonly SourceTableInfo[], filter = ''): SchemaGroup[] {
  const q = filter.trim().toLowerCase();
  const groups = new Map<string, SourceTableInfo[]>();
  for (const t of tables) {
    if (q && !tableKey(t).toLowerCase().includes(q)) continue;
    const list = groups.get(t.schema) ?? [];
    list.push(t);
    groups.set(t.schema, list);
  }
  return [...groups].map(([schema, list]) => ({ schema, tables: list }));
}

export type CheckState = 'all' | 'some' | 'none';

export function checkState(keys: readonly string[], selected: ReadonlySet<string>): CheckState {
  if (keys.length === 0) return 'none';
  let on = 0;
  for (const k of keys) if (selected.has(k)) on++;
  return on === 0 ? 'none' : on === keys.length ? 'all' : 'some';
}

/** Turn a set of keys on or off together (a schema's select-all, or the filtered list). */
export function setMany(selected: ReadonlySet<string>, keys: readonly string[], on: boolean): Set<string> {
  const next = new Set(selected);
  for (const k of keys) {
    if (on) next.add(k);
    else next.delete(k);
  }
  return next;
}

export interface CutReference {
  from: string;
  to: string;
}

/**
 * Foreign keys from a picked table to a listed table that is not picked. The
 * import leaves such a key out (it could never attach), so the screen warns and
 * offers to add the referenced tables.
 */
export function cutReferences(tables: readonly SourceTableInfo[], selected: ReadonlySet<string>): CutReference[] {
  const listed = new Set(tables.map(tableKey));
  const out: CutReference[] = [];
  const seen = new Set<string>();
  for (const t of tables) {
    const from = tableKey(t);
    if (!selected.has(from)) continue;
    for (const to of t.references) {
      if (to === from || !listed.has(to) || selected.has(to)) continue;
      const id = `${from}>${to}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ from, to });
    }
  }
  return out;
}

/** Keys from picked tables to tables outside the list (another schema, such as auth.users). */
export function externalReferences(tables: readonly SourceTableInfo[], selected: ReadonlySet<string>): CutReference[] {
  const listed = new Set(tables.map(tableKey));
  const out: CutReference[] = [];
  for (const t of tables) {
    const from = tableKey(t);
    if (!selected.has(from)) continue;
    for (const to of t.references) if (!listed.has(to)) out.push({ from, to });
  }
  return out;
}

/** The pick plus every listed table it references, directly or through others. */
export function withReferencedTables(tables: readonly SourceTableInfo[], selected: ReadonlySet<string>): Set<string> {
  const byKey = new Map(tables.map((t) => [tableKey(t), t]));
  const next = new Set(selected);
  const queue = [...selected];
  while (queue.length > 0) {
    const t = byKey.get(queue.pop()!);
    if (!t) continue;
    for (const to of t.references) {
      if (byKey.has(to) && !next.has(to)) {
        next.add(to);
        queue.push(to);
      }
    }
  }
  return next;
}

export interface SelectionSummary {
  tables: number;
  /** Sum of the known row estimates. */
  rows: number;
  /** Picked tables whose row count is not known. */
  rowsUnknown: number;
  /** Null when the source listing does not include indexes (API only). */
  indexes: number | null;
  /** Keys between picked tables: these are created. */
  foreignKeys: number;
  primaryKeys: number;
}

export function summarizeSelection(tables: readonly SourceTableInfo[], selected: ReadonlySet<string>): SelectionSummary {
  const s: SelectionSummary = { tables: 0, rows: 0, rowsUnknown: 0, indexes: 0, foreignKeys: 0, primaryKeys: 0 };
  for (const t of tables) {
    if (!selected.has(tableKey(t))) continue;
    s.tables++;
    if (t.rows == null) s.rowsUnknown++;
    else s.rows += t.rows;
    if (t.indexes == null) s.indexes = null;
    else if (s.indexes != null) s.indexes += t.indexes;
    if (t.primaryKey) s.primaryKeys++;
    s.foreignKeys += t.references.filter((to) => selected.has(to)).length;
  }
  return s;
}

/**
 * What the start call sends: undefined when every listed table is picked or the
 * source lists none (the import then copies everything, as it always has), else
 * the picked keys.
 */
export function selectionForApi(tables: readonly SourceTableInfo[], selected: ReadonlySet<string>): string[] | undefined {
  const keys = tables.map(tableKey);
  if (keys.every((k) => selected.has(k))) return undefined;
  return keys.filter((k) => selected.has(k));
}
