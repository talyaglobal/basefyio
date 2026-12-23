/**
 * Catalogue reads of a MySQL source (plan: migration-sources, section 2(c)). Every query here only reads
 * information_schema and runs on a session that is READ ONLY. Names are never pasted into a query as text: a
 * value goes in as `CONVERT(X'<hex>' USING utf8mb4)` (sqlText), an identifier in backticks (mysqlIdent), so neither
 * the server's sql_mode (NO_BACKSLASH_ESCAPES, ANSI_QUOTES) nor a name can change what a statement means.
 */

import { MAX_LISTED_DATABASES } from '../../database-list';

/** The most tables one migration copies; a source with more is refused (one row more is read to tell). */
export const MAX_SOURCE_TABLES = 5000;
/** Objects listed by name under "Not migrated" per kind; the rest are counted. */
export const NOT_MIGRATED_NAMED = 200;
/** Tables whose columns, indexes and keys are read in one query. */
export const CATALOG_CHUNK = 50;

/** MySQL 5.7 and newer; MariaDB 10.3 and newer. */
export const MIN_MYSQL = [5, 7] as const;
export const MIN_MARIADB = [10, 3] as const;

/** A string value for a MySQL statement, independent of sql_mode and of the connection's escaping. */
export function sqlText(value: string): string {
  return `CONVERT(X'${Buffer.from(String(value), 'utf8').toString('hex')}' USING utf8mb4)`;
}

/** A MySQL identifier in backticks (a backtick doubled). */
export function mysqlIdent(name: string): string {
  if (String(name).includes('\u0000')) throw new Error('NUL in an identifier');
  return `\`${String(name).replace(/`/g, '``')}\``;
}

export const VERSION_SQL = 'SELECT VERSION() AS version, DATABASE() AS db';

/** Schemas of the server itself, never offered as a database to migrate. */
export const SYSTEM_SCHEMAS = ['mysql', 'information_schema', 'performance_schema', 'sys'] as const;

/**
 * The databases (MySQL's schemas) this login can see, without the server's own: information_schema.SCHEMATA lists
 * only schemas the login holds some privilege on. One row past the cap is read so a longer list is told apart.
 */
export const DATABASES_SQL = `SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA
   WHERE SCHEMA_NAME NOT IN (${SYSTEM_SCHEMAS.map((s) => sqlText(s)).join(', ')})
   ORDER BY SCHEMA_NAME LIMIT ${MAX_LISTED_DATABASES + 1}`;

/**
 * The size of each listed database (data and indexes of its base tables), read apart from the names with a short
 * timer: on a server with very many tables information_schema.TABLES can be slow, and the list must not wait on it.
 */
export function databaseSizesSql(names: readonly string[]): string {
  return `SELECT TABLE_SCHEMA AS name, COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS bytes
            FROM information_schema.TABLES
           WHERE TABLE_SCHEMA IN (${names.map((n) => sqlText(n)).join(', ')}) AND TABLE_TYPE = 'BASE TABLE'
           GROUP BY TABLE_SCHEMA`;
}

export const SETTINGS_SQL = 'SELECT @@version_comment AS comment, @@global.read_only AS ro, @@character_set_database AS charset';

export function sizeSql(db: string): string {
  return `SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS bytes, COUNT(*) AS tables, COALESCE(SUM(TABLE_ROWS), 0) AS rows_est
            FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${sqlText(db)} AND TABLE_TYPE = 'BASE TABLE'`;
}

/** Whether this login can change anything in the database (a warning only, never a refusal). */
export function writeAccessSql(db: string): string {
  const d = sqlText(db);
  return `SELECT
      (SELECT COUNT(*) FROM information_schema.USER_PRIVILEGES
        WHERE PRIVILEGE_TYPE IN ('INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'SUPER')) +
      (SELECT COUNT(*) FROM information_schema.SCHEMA_PRIVILEGES
        WHERE TABLE_SCHEMA = ${d} AND PRIVILEGE_TYPE IN ('INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE')) +
      (SELECT COUNT(*) FROM information_schema.TABLE_PRIVILEGES
        WHERE TABLE_SCHEMA = ${d} AND PRIVILEGE_TYPE IN ('INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER')) AS n`;
}

/** Base tables, one row past the cap. */
export function tablesSql(db: string): string {
  return `SELECT TABLE_NAME AS name, TABLE_ROWS AS rows_est, DATA_LENGTH + INDEX_LENGTH AS bytes, AUTO_INCREMENT AS auto_inc, ENGINE AS engine
            FROM information_schema.TABLES
           WHERE TABLE_SCHEMA = ${sqlText(db)} AND TABLE_TYPE = 'BASE TABLE'
           ORDER BY TABLE_NAME LIMIT ${MAX_SOURCE_TABLES + 1}`;
}

/** One row per index, for the listing (counts of indexes and unique keys, whether there is a primary key). */
export function indexSummarySql(db: string): string {
  return `SELECT TABLE_NAME AS t, INDEX_NAME AS i, MIN(NON_UNIQUE) AS non_unique
            FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ${sqlText(db)}
           GROUP BY TABLE_NAME, INDEX_NAME LIMIT 200000`;
}

/** Which tables reference which, for the listing. */
export function referencesSql(db: string): string {
  const d = sqlText(db);
  return `SELECT TABLE_NAME AS t, REFERENCED_TABLE_NAME AS r
            FROM information_schema.KEY_COLUMN_USAGE
           WHERE TABLE_SCHEMA = ${d} AND REFERENCED_TABLE_SCHEMA = ${d} AND REFERENCED_TABLE_NAME IS NOT NULL
           GROUP BY TABLE_NAME, REFERENCED_TABLE_NAME LIMIT 200000`;
}

const inList = (names: readonly string[]) => names.map(sqlText).join(', ');

export function columnsSql(db: string, tables: readonly string[]): string {
  return `SELECT TABLE_NAME AS t, COLUMN_NAME AS name, ORDINAL_POSITION AS pos, COLUMN_DEFAULT AS dflt, IS_NULLABLE AS nullable,
                 DATA_TYPE AS data_type, COLUMN_TYPE AS column_type, CHARACTER_MAXIMUM_LENGTH AS char_len,
                 NUMERIC_PRECISION AS num_prec, NUMERIC_SCALE AS num_scale, DATETIME_PRECISION AS dt_prec,
                 COLLATION_NAME AS coll, EXTRA AS extra
            FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = ${sqlText(db)} AND TABLE_NAME IN (${inList(tables)})
           ORDER BY TABLE_NAME, ORDINAL_POSITION`;
}

/** Index key parts. EXPRESSION exists from MySQL 8.0.13; `withExpression` false reads servers without it. */
export function statisticsSql(db: string, tables: readonly string[], withExpression: boolean): string {
  return `SELECT TABLE_NAME AS t, INDEX_NAME AS i, NON_UNIQUE AS non_unique, SEQ_IN_INDEX AS seq, COLUMN_NAME AS col,
                 SUB_PART AS sub_part, COLLATION AS coll, INDEX_TYPE AS type${withExpression ? ', EXPRESSION AS expr' : ', NULL AS expr'}
            FROM information_schema.STATISTICS
           WHERE TABLE_SCHEMA = ${sqlText(db)} AND TABLE_NAME IN (${inList(tables)})
           ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`;
}

export function foreignKeysSql(db: string, tables: readonly string[]): string {
  const d = sqlText(db);
  return `SELECT k.TABLE_NAME AS t, k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.ORDINAL_POSITION AS pos,
                 k.REFERENCED_TABLE_SCHEMA AS ref_schema, k.REFERENCED_TABLE_NAME AS ref_table, k.REFERENCED_COLUMN_NAME AS ref_col,
                 r.UPDATE_RULE AS on_update, r.DELETE_RULE AS on_delete
            FROM information_schema.KEY_COLUMN_USAGE k
            JOIN information_schema.REFERENTIAL_CONSTRAINTS r
              ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
           WHERE k.TABLE_SCHEMA = ${d} AND k.TABLE_NAME IN (${inList(tables)}) AND k.REFERENCED_TABLE_NAME IS NOT NULL
           ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`;
}

/** What the database holds that a migration does not bring: one query per kind, names first, then the count. */
export function notMigratedSql(db: string): Array<{ kind: string; reason: string; names: string; count: string }> {
  const d = sqlText(db);
  return [
    {
      kind: 'view',
      reason: 'Views are not migrated; their SQL is MySQL SQL.',
      names: `SELECT TABLE_NAME AS name FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ${d} ORDER BY TABLE_NAME LIMIT ${NOT_MIGRATED_NAMED}`,
      count: `SELECT COUNT(*) AS n FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ${d}`,
    },
    {
      kind: 'routine',
      reason: 'Stored procedures and functions are not migrated; their code is MySQL SQL.',
      names: `SELECT CONCAT(LOWER(ROUTINE_TYPE), ' ', ROUTINE_NAME) AS name FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${d} ORDER BY ROUTINE_NAME LIMIT ${NOT_MIGRATED_NAMED}`,
      count: `SELECT COUNT(*) AS n FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${d}`,
    },
    {
      kind: 'trigger',
      reason: 'Triggers are not migrated; their code is MySQL SQL.',
      names: `SELECT CONCAT(EVENT_OBJECT_TABLE, '.', TRIGGER_NAME) AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${d} ORDER BY TRIGGER_NAME LIMIT ${NOT_MIGRATED_NAMED}`,
      count: `SELECT COUNT(*) AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${d}`,
    },
    {
      kind: 'event',
      reason: 'Scheduled events are not migrated.',
      names: `SELECT EVENT_NAME AS name FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ${d} ORDER BY EVENT_NAME LIMIT ${NOT_MIGRATED_NAMED}`,
      count: `SELECT COUNT(*) AS n FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ${d}`,
    },
    {
      kind: 'check constraint',
      reason: 'CHECK constraints are not migrated; their expressions are MySQL SQL.',
      names: `SELECT CONCAT(TABLE_NAME, '.', CONSTRAINT_NAME) AS name FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = ${d} AND CONSTRAINT_TYPE = 'CHECK' ORDER BY TABLE_NAME LIMIT ${NOT_MIGRATED_NAMED}`,
      count: `SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = ${d} AND CONSTRAINT_TYPE = 'CHECK'`,
    },
  ];
}

/** "8.0.36", "10.11.6-MariaDB-1:10.11.6+maria~ubu2204", "5.5.5-10.6.12-MariaDB" (an old proxy prefix). */
export function parseVersion(version: string, comment = ''): { label: string; major: number; minor: number; mariadb: boolean; vitess: boolean } {
  const v = String(version ?? '').replace(/^5\.5\.5-/, '');
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(v);
  const mariadb = /mariadb/i.test(v) || /mariadb/i.test(comment);
  const vitess = /vitess|planetscale/i.test(v) || /vitess|planetscale/i.test(comment);
  const major = m ? Number(m[1]) : 0;
  const minor = m ? Number(m[2]) : 0;
  const number = m ? `${m[1]}.${m[2]}${m[3] !== undefined ? `.${m[3]}` : ''}` : 'unknown version';
  const label = `${mariadb ? 'MariaDB' : 'MySQL'} ${number}${vitess ? ' (Vitess)' : ''}`;
  return { label, major, minor, mariadb, vitess };
}

export function isSupportedVersion(v: { major: number; minor: number; mariadb: boolean }): boolean {
  const [maj, min] = v.mariadb ? MIN_MARIADB : MIN_MYSQL;
  return v.major > maj || (v.major === maj && v.minor >= min);
}

/** Storage engines without transactions: a snapshot does not hold them still. */
export const NON_TRANSACTIONAL_ENGINES = new Set(['myisam', 'memory', 'heap', 'archive', 'csv', 'aria', 'merge', 'mrg_myisam', 'blackhole']);

export const UNSUPPORTED_VERSION = 'This server version cannot be migrated: MySQL 5.7 or newer, or MariaDB 10.3 or newer, is needed.';
