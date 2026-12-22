/**
 * SQL for the relational tables Sheet to App generates: the table itself, its primary key and the
 * links between tables. Generation and schema migrations build their statements here, so both name
 * the constraints the same way.
 */

/** Column every generated table gets as its key, unless one of its own columns was chosen. */
export const SYSTEM_KEY = 'id';

export interface TableLink {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

/** Quote an identifier; names are validated long before, this is the last check before they become SQL. */
function q(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid identifier "${name}"`);
  return `"${name}"`;
}

const table = (name: string) => `"public".${q(name)}`;

/** The name Postgres itself gives a primary key (it shortens the table name, not the suffix). */
const pkeyName = (t: string) => `${t.slice(0, 58)}_pkey`;
const uniqueName = (t: string, c: string) => `${t}_${c}_key`.slice(0, 63);
const fkeyName = (t: string, c: string) => `${t}_${c}_fkey`.slice(0, 63);

const SYSTEM_KEY_DEF = `${q(SYSTEM_KEY)} UUID DEFAULT gen_random_uuid()`;

/** `primaryKey` names one of `columns`; without it the table gets a generated `id`. */
export function createTableSql(
  name: string,
  columns: Array<{ name: string; type: string; nullable: boolean }>,
  primaryKey?: string,
): string {
  const defs = [
    ...(primaryKey ? [] : [SYSTEM_KEY_DEF]),
    ...columns.map((c) => `${q(c.name)} ${c.type}${c.nullable && c.name !== primaryKey ? '' : ' NOT NULL'}`),
    `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`,
    `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`,
    `CONSTRAINT ${q(pkeyName(name))} PRIMARY KEY (${q(primaryKey ?? SYSTEM_KEY)})`,
  ];
  return `CREATE TABLE ${table(name)} (\n  ${defs.join(',\n  ')}\n)`;
}

/** Take the current key away: the generated `id` column goes, a chosen column only stops being the key. */
export function dropPrimaryKeySql(name: string, primaryKey?: string): string {
  return primaryKey
    ? `ALTER TABLE ${table(name)} DROP CONSTRAINT ${q(pkeyName(name))}`
    : `ALTER TABLE ${table(name)} DROP COLUMN ${q(SYSTEM_KEY)}`;
}

export function addPrimaryKeySql(name: string, primaryKey?: string): string {
  const constraint = `CONSTRAINT ${q(pkeyName(name))} PRIMARY KEY`;
  return primaryKey
    ? `ALTER TABLE ${table(name)} ADD ${constraint} (${q(primaryKey)})`
    : `ALTER TABLE ${table(name)} ADD COLUMN ${SYSTEM_KEY_DEF} ${constraint}`;
}

/**
 * A link needs a unique column to point at. Add the constraint only when no single-column key or
 * unique index covers the column yet: it may be the primary key, or already serve another link.
 */
export function ensureUniqueSql(name: string, column: string): string {
  return `DO $do$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = '${table(name)}'::regclass AND a.attname = '${q(column).slice(1, -1)}'
      AND i.indisunique AND i.indisvalid AND i.indimmediate AND i.indnkeyatts = 1 AND i.indpred IS NULL
  ) THEN
    ALTER TABLE ${table(name)} ADD CONSTRAINT ${q(uniqueName(name, column))} UNIQUE (${q(column)});
  END IF;
END $do$`;
}

export function addForeignKeySql(l: TableLink): string {
  return `ALTER TABLE ${table(l.fromTable)} ADD CONSTRAINT ${q(fkeyName(l.fromTable, l.fromColumn))} FOREIGN KEY (${q(l.fromColumn)}) REFERENCES ${table(l.toTable)} (${q(l.toColumn)})`;
}

/** IF EXISTS: a link whose rows did not fit was reported and never added. */
export function dropForeignKeySql(l: TableLink): string {
  return `ALTER TABLE ${table(l.fromTable)} DROP CONSTRAINT IF EXISTS ${q(fkeyName(l.fromTable, l.fromColumn))}`;
}
