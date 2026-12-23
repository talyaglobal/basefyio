/**
 * The data model while it is being edited in Sheet to App. Tables and columns carry a stable key,
 * so a link or a primary key follows its column while the names change, even when two names are
 * the same for a moment as someone types.
 */
import type { Translator } from '@/lib/i18n/translator';
import type { DataModel, DataModelTable, InferredColumn } from './types';

/** The key every table gets on its own while none of its columns is chosen. */
const GENERATED_KEY = 'id';

export interface DraftColumn extends InferredColumn {
  key: string;
  /** Not from the file: its header in the file, if any, is the name it ends up with. */
  added?: boolean;
  /** Key of the column this one points at, or `<table key>:id` for a generated id. */
  link?: string;
}

export interface DraftTable extends Omit<DataModelTable, 'columns' | 'primaryKey'> {
  key: string;
  columns: DraftColumn[];
  /** Key of the chosen column; empty for the generated id. */
  primaryKey: string;
}

export interface BlueprintDraft {
  tables: DraftTable[];
  warnings?: string[];
  /** Number for the next added column's key. */
  next: number;
}

export interface LinkOption {
  value: string;
  label: string;
}

const generatedId = (tableKey: string) => `${tableKey}:id`;

export function toDraft(model: DataModel): BlueprintDraft {
  const tables: DraftTable[] = model.tables.map((t, ti) => {
    const columns = t.columns.map((c, ci) => ({ ...c, key: `t${ti}c${ci}` }));
    return {
      ...t,
      key: `t${ti}`,
      columns,
      primaryKey: columns.find((c) => c.name === t.primaryKey)?.key ?? '',
    };
  });
  for (const r of model.relations ?? []) {
    const from = tables.find((t) => t.name === r.fromTable)?.columns.find((c) => c.name === r.fromColumn);
    const to = tables.find((t) => t.name === r.toTable);
    if (!from || !to) continue;
    from.link =
      to.columns.find((c) => c.name === r.toColumn)?.key ??
      (r.toColumn === GENERATED_KEY && !to.primaryKey ? generatedId(to.key) : undefined);
  }
  return { tables, warnings: model.warnings, next: 0 };
}

function target(draft: BlueprintDraft, link: string | undefined): { table: string; column: string; type: string } | null {
  for (const t of draft.tables) {
    if (link === generatedId(t.key)) return { table: t.name, column: GENERATED_KEY, type: 'uuid' };
    const c = t.columns.find((x) => x.key === link);
    if (c) return { table: t.name, column: c.name, type: c.type };
  }
  return null;
}

export function fromDraft(draft: BlueprintDraft): DataModel {
  const relations: NonNullable<DataModel['relations']> = [];
  const tables = draft.tables.map(({ key: _key, primaryKey, columns, ...t }) => ({
    ...t,
    ...(primaryKey ? { primaryKey: columns.find((c) => c.key === primaryKey)?.name } : {}),
    columns: columns.map(({ key: _columnKey, added, link, ...c }) => {
      const to = target(draft, link);
      if (to) relations.push({ fromTable: t.name, fromColumn: c.name, toTable: to.table, toColumn: to.column });
      return added ? { ...c, originalName: c.name } : c;
    }),
  }));
  return {
    tables,
    ...(relations.length ? { relations } : {}),
    ...(draft.warnings ? { warnings: draft.warnings } : {}),
  };
}

const mapTable = (draft: BlueprintDraft, tableKey: string, change: (t: DraftTable) => DraftTable): BlueprintDraft => ({
  ...draft,
  tables: draft.tables.map((t) => (t.key === tableKey ? change(t) : t)),
});

const dropLinksTo = (draft: BlueprintDraft, link: string): BlueprintDraft => ({
  ...draft,
  tables: draft.tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => (c.link === link ? { ...c, link: undefined } : c)),
  })),
});

export function renameTable(draft: BlueprintDraft, tableKey: string, name: string): BlueprintDraft {
  return mapTable(draft, tableKey, (t) => ({ ...t, name }));
}

export function editColumn(
  draft: BlueprintDraft,
  tableKey: string,
  columnKey: string,
  patch: Partial<Pick<DraftColumn, 'name' | 'type' | 'nullable' | 'link'>>,
): BlueprintDraft {
  return mapTable(draft, tableKey, (t) => ({
    ...t,
    columns: t.columns.map((c) => (c.key === columnKey ? { ...c, ...patch } : c)),
  }));
}

export function addColumn(draft: BlueprintDraft, tableKey: string): BlueprintDraft {
  const next = draft.next + 1;
  return {
    ...mapTable(draft, tableKey, (t) => {
      let n = t.columns.length + 1;
      while (t.columns.some((c) => c.name === `column_${n}`)) n++;
      const name = `column_${n}`;
      const column: DraftColumn = {
        key: `new${next}`, name, originalName: name, type: 'text', nullable: true, sampleValues: [], added: true,
      };
      return { ...t, columns: [...t.columns, column] };
    }),
    next,
  };
}

/** Remove a column; a key made of it goes back to the generated id, links to it go away. */
export function removeColumn(draft: BlueprintDraft, tableKey: string, columnKey: string): BlueprintDraft {
  const without = mapTable(draft, tableKey, (t) => ({
    ...t,
    primaryKey: t.primaryKey === columnKey ? '' : t.primaryKey,
    columns: t.columns.filter((c) => c.key !== columnKey),
  }));
  return dropLinksTo(without, columnKey);
}

/** Choose the key ('' = generated id). A key is never empty; without the generated id nothing can point at it. */
export function setPrimaryKey(draft: BlueprintDraft, tableKey: string, columnKey: string): BlueprintDraft {
  const changed = mapTable(draft, tableKey, (t) => ({
    ...t,
    primaryKey: columnKey,
    columns: t.columns.map((c) => (c.key === columnKey ? { ...c, nullable: false } : c)),
  }));
  return columnKey ? dropLinksTo(changed, generatedId(tableKey)) : changed;
}

const isWhole = (type: string) => type === 'integer' || type === 'bigint';
const typesFit = (a: string, b: string) => a !== 'jsonb' && (a === b || (isWhole(a) && isWhole(b)));

/** What a column can point at: every column of a matching type, keys first. */
export function linkOptions(draft: BlueprintDraft, column: DraftColumn, tr: Translator<'blueprints'>): LinkOption[] {
  const keys: LinkOption[] = [];
  const others: LinkOption[] = [];
  for (const t of draft.tables) {
    if (!t.primaryKey && typesFit(column.type, 'uuid')) {
      keys.push({ value: generatedId(t.key), label: tr('editor.linkGenerated', { column: `${t.name}.${GENERATED_KEY}` }) });
    }
    for (const c of t.columns) {
      if (c.key === column.key || !typesFit(column.type, c.type)) continue;
      (c.key === t.primaryKey ? keys : others).push({ value: c.key, label: `${t.name}.${c.name}` });
    }
  }
  const options = [...keys, ...others];
  // A type changed after the link was set: keep showing the link, so it is clear what to fix.
  const current = target(draft, column.link);
  if (column.link && current && !options.some((o) => o.value === column.link)) {
    options.unshift({ value: column.link, label: tr('editor.linkOtherType', { column: `${current.table}.${current.column}`, type: current.type }) });
  }
  return options;
}
