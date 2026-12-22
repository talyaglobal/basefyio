import { InferredType } from '../data-import/lib/type-inferrer';
import { DataModel, DataModelRelation, DataModelTable } from '../blueprint/blueprint.types';
import {
  addForeignKeySql,
  addPrimaryKeySql,
  dropForeignKeySql,
  dropPrimaryKeySql,
  ensureUniqueSql,
} from '../projects/relational-ddl';

const PG_TYPE: Record<InferredType, string> = {
  boolean: 'BOOLEAN',
  integer: 'INTEGER',
  bigint: 'BIGINT',
  numeric: 'NUMERIC',
  uuid: 'UUID',
  date: 'DATE',
  timestamptz: 'TIMESTAMPTZ',
  jsonb: 'JSONB',
  text: 'TEXT',
};

function pg(type: string): string {
  return PG_TYPE[type as InferredType] ?? 'TEXT';
}

export type ChangeKind =
  | 'create_table'
  | 'drop_table'
  | 'add_column'
  | 'drop_column'
  | 'alter_column_type'
  | 'change_primary_key'
  | 'add_foreign_key'
  | 'drop_foreign_key';

export type Safety = 'safe' | 'review' | 'destructive';

export interface MigrationChange {
  kind: ChangeKind;
  table: string;
  column?: string;
  detail: string;
  safety: Safety;
}

export interface MigrationPlan {
  changes: MigrationChange[];
  /** ALTER/DROP statements to run in a transaction. */
  statements: string[];
  /** New tables, created via CollectionService.createRelationalTable on apply. */
  newTables: DataModelTable[];
  hasDestructive: boolean;
}

function q(ident: string): string {
  return `"${ident}"`;
}

function tableMap(m: DataModel): Map<string, DataModelTable> {
  return new Map((m.tables ?? []).map((t) => [t.name, t]));
}

const linkKey = (r: DataModelRelation) => `${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn}`;

/**
 * Foreign keys to remove before and add after the table changes. A link that stays is rebuilt when
 * the key or a column type under it changes, because Postgres refuses to change those in place.
 */
function diffLinks(from: DataModel, to: DataModel) {
  const fromTables = tableMap(from);
  const toTables = tableMap(to);
  const before = new Map((from.relations ?? []).map((r) => [linkKey(r), r]));
  const after = new Map((to.relations ?? []).map((r) => [linkKey(r), r]));
  const typeOf = (tables: Map<string, DataModelTable>, table: string, column: string) =>
    tables.get(table)?.columns.find((c) => c.name === column)?.type;
  const mustRebuild = (r: DataModelRelation) =>
    fromTables.get(r.toTable)?.primaryKey !== toTables.get(r.toTable)?.primaryKey ||
    typeOf(fromTables, r.fromTable, r.fromColumn) !== typeOf(toTables, r.fromTable, r.fromColumn) ||
    typeOf(fromTables, r.toTable, r.toColumn) !== typeOf(toTables, r.toTable, r.toColumn);

  const changes: MigrationChange[] = [];
  const drops: string[] = [];
  const adds: string[] = [];
  const add = (r: DataModelRelation) => adds.push(ensureUniqueSql(r.toTable, r.toColumn), addForeignKeySql(r));
  for (const [key, r] of before) {
    // Dropping a table takes its own links with it.
    if (!toTables.has(r.fromTable)) continue;
    if (!after.has(key)) {
      drops.push(dropForeignKeySql(r));
      changes.push({
        kind: 'drop_foreign_key',
        table: r.fromTable,
        column: r.fromColumn,
        detail: `Remove link ${key}`,
        safety: 'safe',
      });
    } else if (mustRebuild(r)) {
      drops.push(dropForeignKeySql(r));
      add(r);
    }
  }
  for (const [key, r] of after) {
    if (before.has(key)) continue;
    add(r);
    changes.push({
      kind: 'add_foreign_key',
      table: r.fromTable,
      column: r.fromColumn,
      detail: `Add link ${key} (existing rows must match, and ${r.toTable}.${r.toColumn} must be unique)`,
      safety: 'safe',
    });
  }
  return { changes, drops, adds };
}

/** Compute the schema diff from one data model to another. */
export function diffDataModels(from: DataModel, to: DataModel): MigrationPlan {
  const fromTables = tableMap(from);
  const toTables = tableMap(to);
  const changes: MigrationChange[] = [];
  const statements: string[] = [];
  const newTables: DataModelTable[] = [];
  // Order matters: links go first, then the old keys, then tables and columns, the new keys, the links.
  const links = diffLinks(from, to);
  const keyDrops: string[] = [];
  const keyAdds: string[] = [];

  // New tables.
  for (const [name, table] of toTables) {
    if (!fromTables.has(name)) {
      newTables.push(table);
      changes.push({
        kind: 'create_table',
        table: name,
        detail: `Create table "${name}" with ${table.columns.length} column(s)`,
        safety: 'safe',
      });
    }
  }

  // Dropped tables.
  for (const [name] of fromTables) {
    if (!toTables.has(name)) {
      statements.push(`DROP TABLE IF EXISTS "public".${q(name)} CASCADE`);
      changes.push({
        kind: 'drop_table',
        table: name,
        detail: `Drop table "${name}" (data loss)`,
        safety: 'destructive',
      });
    }
  }

  // Column-level diffs for tables present in both.
  for (const [name, toTable] of toTables) {
    const fromTable = fromTables.get(name);
    if (!fromTable) continue;
    const fromCols = new Map(fromTable.columns.map((c) => [c.name, c]));
    const toCols = new Map(toTable.columns.map((c) => [c.name, c]));

    if (fromTable.primaryKey !== toTable.primaryKey) {
      keyDrops.push(dropPrimaryKeySql(name, fromTable.primaryKey));
      // A former key keeps its NOT NULL unless the model says otherwise.
      if (fromTable.primaryKey && toCols.get(fromTable.primaryKey)?.nullable) {
        keyDrops.push(`ALTER TABLE "public".${q(name)} ALTER COLUMN ${q(fromTable.primaryKey)} DROP NOT NULL`);
      }
      keyAdds.push(addPrimaryKeySql(name, toTable.primaryKey));
      changes.push({
        kind: 'change_primary_key',
        table: name,
        column: toTable.primaryKey,
        detail: toTable.primaryKey
          ? `Make "${toTable.primaryKey}" the primary key of "${name}" (its values must be unique and not empty)${
              fromTable.primaryKey ? '' : ' and drop the generated "id" column (data loss)'
            }`
          : `Add a generated "id" column to "${name}" as its primary key`,
        safety: fromTable.primaryKey ? 'review' : 'destructive',
      });
    }

    for (const [col, c] of toCols) {
      if (!fromCols.has(col)) {
        // Always add as nullable so it succeeds on tables that already hold rows.
        statements.push(
          `ALTER TABLE "public".${q(name)} ADD COLUMN ${q(col)} ${pg(c.type)}`,
        );
        changes.push({
          kind: 'add_column',
          table: name,
          column: col,
          detail: `Add column "${col}" (${pg(c.type)})`,
          safety: 'safe',
        });
      }
    }

    for (const [col] of fromCols) {
      if (!toCols.has(col)) {
        statements.push(`ALTER TABLE "public".${q(name)} DROP COLUMN ${q(col)}`);
        changes.push({
          kind: 'drop_column',
          table: name,
          column: col,
          detail: `Drop column "${col}" (data loss)`,
          safety: 'destructive',
        });
      }
    }

    for (const [col, toCol] of toCols) {
      const fromCol = fromCols.get(col);
      if (fromCol && fromCol.type !== toCol.type) {
        statements.push(
          `ALTER TABLE "public".${q(name)} ALTER COLUMN ${q(col)} TYPE ${pg(
            toCol.type,
          )} USING ${q(col)}::${pg(toCol.type)}`,
        );
        changes.push({
          kind: 'alter_column_type',
          table: name,
          column: col,
          detail: `Change "${col}" type ${pg(fromCol.type)} → ${pg(toCol.type)} (may fail/lose data)`,
          safety: 'review',
        });
      }
    }
  }

  changes.push(...links.changes);
  return {
    changes,
    statements: [...links.drops, ...keyDrops, ...statements, ...keyAdds, ...links.adds],
    newTables,
    hasDestructive: changes.some((c) => c.safety !== 'safe'),
  };
}
