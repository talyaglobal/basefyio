/**
 * Catalogue reads of a Microsoft SQL Server source. Every query here only reads the catalogue views (sys.*) of the
 * database the login opened, and runs on a session that never writes. No name from the source or the user is ever
 * pasted into a query: tables are named by their object id (an integer we check), identifiers are bracketed by
 * mssqlIdent (a closing bracket doubled), so neither a name nor a server setting can change what a statement means.
 */

import { MAX_LISTED_DATABASES } from '../../database-list';

/** The most tables one migration copies; a source with more is refused (one row more is read to tell). */
export const MAX_SOURCE_TABLES = 5000;
/** Objects listed by name under "Not migrated" per kind; the rest are counted. */
export const NOT_MIGRATED_NAMED = 200;
/** Tables whose columns, indexes and keys are read in one query. */
export const CATALOG_CHUNK = 50;

/** SQL Server 2016 (13.x) and newer; Azure SQL Database and Azure SQL Managed Instance whatever version they report. */
export const MIN_MSSQL_MAJOR = 13;

/** A SQL Server identifier in brackets (a closing bracket doubled). */
export function mssqlIdent(name: string): string {
  const s = String(name);
  if (s.includes('\u0000')) throw new Error('NUL in an identifier');
  if (s.length > 128) throw new Error('identifier longer than 128 characters');
  return `[${s.replace(/]/g, ']]')}]`;
}

/** `[schema].[table]`. */
export function mssqlTable(schema: string, table: string): string {
  return `${mssqlIdent(schema)}.${mssqlIdent(table)}`;
}

/** An object id list for `IN (...)`: integers only, checked here. */
export function idList(ids: readonly number[]): string {
  if (!ids.length) throw new Error('empty id list');
  for (const id of ids) if (!Number.isSafeInteger(id)) throw new Error('an object id is not an integer');
  return ids.join(', ');
}

export const VERSION_SQL = `SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) AS version,
       CAST(SERVERPROPERTY('EngineEdition') AS int) AS edition,
       DB_NAME() AS db,
       CAST(DATABASEPROPERTYEX(DB_NAME(), 'Updateability') AS nvarchar(32)) AS updateability,
       CAST(DATABASEPROPERTYEX(DB_NAME(), 'Collation') AS nvarchar(128)) AS collation`;

/** The server's own databases, never offered as a database to migrate. */
export const SYSTEM_DATABASES = ['master', 'tempdb', 'model', 'msdb'] as const;

/** Where a validate without a database signs in: every login may open master (as guest), and from there sys.databases lists the server's databases. */
export const LISTING_DATABASE = 'master';

/**
 * The databases a person could migrate: online, not the server's own, and ones this login may open (HAS_DBACCESS),
 * so a pick never ends at "cannot open database". One row past the cap is read so a longer list is told apart.
 */
export const DATABASES_SQL = `SELECT TOP (${MAX_LISTED_DATABASES + 1}) d.name AS name
  FROM sys.databases d
 WHERE d.state = 0 AND d.name NOT IN (${SYSTEM_DATABASES.map((n) => `N'${n}'`).join(', ')}) AND HAS_DBACCESS(d.name) = 1
 ORDER BY d.name`;

/**
 * The size of each database (its data and log files, 8 KB pages), read apart from the names: sys.master_files needs a
 * server permission many logins lack (it then answers no rows) and does not exist on Azure SQL Database (an error).
 * Either way the names are listed without sizes.
 */
export const DATABASE_SIZES_SQL = `SELECT d.name AS name, CAST(SUM(CAST(f.size AS bigint)) * 8192 AS bigint) AS bytes
  FROM sys.master_files f JOIN sys.databases d ON d.database_id = f.database_id
 WHERE d.state = 0
 GROUP BY d.name`;

/** Whether the database keeps row versions for SNAPSHOT (and for READ COMMITTED). */
export const SNAPSHOT_SQL = `SELECT snapshot_isolation_state AS si, CAST(is_read_committed_snapshot_on AS int) AS rcsi
  FROM sys.databases WHERE database_id = DB_ID()`;

export const SIZE_SQL = `SELECT CAST(SUM(a.total_pages) AS bigint) * 8192 AS bytes
  FROM sys.allocation_units a
  JOIN sys.partitions p ON a.container_id = p.partition_id
  JOIN sys.tables t ON t.object_id = p.object_id
 WHERE t.is_ms_shipped = 0`;

/** Whether this login can change anything in the database (a warning only, never a refusal). */
export const WRITE_ACCESS_SQL = `SELECT
    ISNULL(IS_SRVROLEMEMBER('sysadmin'), 0) + ISNULL(IS_ROLEMEMBER('db_owner'), 0) + ISNULL(IS_ROLEMEMBER('db_datawriter'), 0) +
    ISNULL(IS_ROLEMEMBER('db_ddladmin'), 0) +
    ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'INSERT'), 0) + ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'UPDATE'), 0) +
    ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'DELETE'), 0) + ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'ALTER'), 0) +
    CASE WHEN EXISTS (
      SELECT 1 FROM sys.tables t
       WHERE t.is_ms_shipped = 0
         AND (HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(t.schema_id)) + '.' + QUOTENAME(t.name), 'OBJECT', 'INSERT') = 1
           OR HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(t.schema_id)) + '.' + QUOTENAME(t.name), 'OBJECT', 'UPDATE') = 1
           OR HAS_PERMS_BY_NAME(QUOTENAME(SCHEMA_NAME(t.schema_id)) + '.' + QUOTENAME(t.name), 'OBJECT', 'DELETE') = 1)
    ) THEN 1 ELSE 0 END AS n`;

/** User tables (external tables have no data here), one row past the cap. */
export const TABLES_SQL = `SELECT TOP (${MAX_SOURCE_TABLES + 1}) t.object_id AS id, s.name AS sch, t.name AS name,
       (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) AS rows_est,
       (SELECT CAST(SUM(a.total_pages) AS bigint) * 8192 FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id
         WHERE p.object_id = t.object_id) AS bytes,
       CAST(t.is_memory_optimized AS int) AS mem, CAST(t.temporal_type AS int) AS temporal
  FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
 WHERE t.is_ms_shipped = 0 AND t.is_external = 0
 ORDER BY s.name, t.name`;

/** One row per index, for the listing (counts of indexes and unique keys, whether there is a primary key). */
export const INDEX_SUMMARY_SQL = `SELECT TOP (200000) i.object_id AS id, CAST(i.is_primary_key AS int) AS pk, CAST(i.is_unique AS int) AS uq
  FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
 WHERE t.is_ms_shipped = 0 AND i.type IN (1, 2, 7) AND i.is_hypothetical = 0`;

/** Which tables reference which, for the listing. */
export const REFERENCES_SQL = `SELECT DISTINCT TOP (200000) fk.parent_object_id AS id, fk.referenced_object_id AS ref FROM sys.foreign_keys fk`;

export function columnsSql(ids: readonly number[]): string {
  return `SELECT c.object_id AS id, c.name AS name, c.column_id AS pos, ty.name AS type_name, bt.name AS base_type,
       CAST(ty.is_user_defined AS int) AS udt, CAST(ty.is_assembly_type AS int) AS clr, SCHEMA_NAME(ty.schema_id) AS type_schema,
       c.max_length AS max_len, c.precision AS prec, c.scale AS scale, CAST(c.is_nullable AS int) AS nullable,
       CAST(c.is_identity AS int) AS ident, CAST(c.is_computed AS int) AS computed, c.collation_name AS coll,
       dc.definition AS dflt, CONVERT(nvarchar(48), ic.seed_value) AS seed, CONVERT(nvarchar(48), ic.increment_value) AS incr,
       CONVERT(nvarchar(48), ic.last_value) AS last_value, CAST(c.generated_always_type AS int) AS gen, CAST(c.is_rowguidcol AS int) AS rowguid
  FROM sys.columns c
  JOIN sys.types ty ON ty.user_type_id = c.user_type_id
  LEFT JOIN sys.types bt ON bt.user_type_id = c.system_type_id
  LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
  LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
 WHERE c.object_id IN (${idList(ids)})
 ORDER BY c.object_id, c.column_id`;
}

/** Index key and included columns, in key order. */
export function indexesSql(ids: readonly number[]): string {
  return `SELECT i.object_id AS id, i.index_id AS ix, i.name AS name, CAST(i.type AS int) AS kind, CAST(i.is_unique AS int) AS uq,
       CAST(i.is_primary_key AS int) AS pk, CAST(i.is_unique_constraint AS int) AS uc, CAST(i.has_filter AS int) AS filtered,
       CAST(i.is_disabled AS int) AS disabled, ic.key_ordinal AS ord, CAST(ic.is_included_column AS int) AS inc,
       CAST(ic.is_descending_key AS int) AS dsc, c.name AS col
  FROM sys.indexes i
  JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
  JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
 WHERE i.object_id IN (${idList(ids)}) AND i.type > 0 AND i.is_hypothetical = 0
 ORDER BY i.object_id, i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id`;
}

export function foreignKeysSql(ids: readonly number[]): string {
  return `SELECT fk.parent_object_id AS id, fk.object_id AS fk_id, fk.name AS name, fk.referenced_object_id AS ref_id,
       fkc.constraint_column_id AS pos, pc.name AS col, rc.name AS ref_col,
       CAST(fk.delete_referential_action AS int) AS on_delete, CAST(fk.update_referential_action AS int) AS on_update,
       CAST(fk.is_disabled AS int) AS disabled
  FROM sys.foreign_keys fk
  JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
  JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
  JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
 WHERE fk.parent_object_id IN (${idList(ids)})
 ORDER BY fk.parent_object_id, fk.object_id, fkc.constraint_column_id`;
}

/** What the database holds that a migration does not bring: one query per kind, names first, then the count. */
export function notMigratedSql(): Array<{ kind: string; reason: string; names: string; count: string }> {
  const top = `TOP (${NOT_MIGRATED_NAMED})`;
  const routineTypes = `('P', 'PC', 'FN', 'IF', 'TF', 'FS', 'FT', 'X', 'AF')`;
  return [
    {
      kind: 'view',
      reason: 'Views are not migrated; their SQL is T-SQL.',
      names: `SELECT ${top} SCHEMA_NAME(schema_id) + N'.' + name AS name FROM sys.views WHERE is_ms_shipped = 0 ORDER BY SCHEMA_NAME(schema_id), name`,
      count: `SELECT COUNT(*) AS n FROM sys.views WHERE is_ms_shipped = 0`,
    },
    {
      kind: 'routine',
      reason: 'Stored procedures and functions are not migrated; their code is T-SQL (or .NET).',
      names: `SELECT ${top} CASE WHEN type IN ('P', 'PC', 'X') THEN N'procedure ' ELSE N'function ' END + SCHEMA_NAME(schema_id) + N'.' + name AS name
                FROM sys.objects WHERE is_ms_shipped = 0 AND type IN ${routineTypes} ORDER BY SCHEMA_NAME(schema_id), name`,
      count: `SELECT COUNT(*) AS n FROM sys.objects WHERE is_ms_shipped = 0 AND type IN ${routineTypes}`,
    },
    {
      kind: 'trigger',
      reason: 'Triggers are not migrated; their code is T-SQL.',
      names: `SELECT ${top} CASE WHEN parent_class = 1 THEN OBJECT_SCHEMA_NAME(parent_id) + N'.' + OBJECT_NAME(parent_id) + N'.' ELSE N'database ' END + name AS name
                FROM sys.triggers WHERE is_ms_shipped = 0 ORDER BY name`,
      count: `SELECT COUNT(*) AS n FROM sys.triggers WHERE is_ms_shipped = 0`,
    },
    {
      kind: 'check constraint',
      reason: 'CHECK constraints are not migrated; their expressions are T-SQL.',
      names: `SELECT ${top} OBJECT_SCHEMA_NAME(parent_object_id) + N'.' + OBJECT_NAME(parent_object_id) + N'.' + name AS name
                FROM sys.check_constraints WHERE is_ms_shipped = 0 ORDER BY name`,
      count: `SELECT COUNT(*) AS n FROM sys.check_constraints WHERE is_ms_shipped = 0`,
    },
    {
      kind: 'sequence',
      reason: 'Sequences are not migrated; identity columns are.',
      names: `SELECT ${top} SCHEMA_NAME(schema_id) + N'.' + name AS name FROM sys.sequences WHERE is_ms_shipped = 0 ORDER BY name`,
      count: `SELECT COUNT(*) AS n FROM sys.sequences WHERE is_ms_shipped = 0`,
    },
    {
      kind: 'synonym',
      reason: 'Synonyms are not migrated.',
      names: `SELECT ${top} SCHEMA_NAME(schema_id) + N'.' + name AS name FROM sys.synonyms WHERE is_ms_shipped = 0 ORDER BY name`,
      count: `SELECT COUNT(*) AS n FROM sys.synonyms WHERE is_ms_shipped = 0`,
    },
    {
      kind: 'user-defined type',
      reason: 'User-defined types are not migrated; a column of an alias type is created with its base type.',
      names: `SELECT ${top} SCHEMA_NAME(schema_id) + N'.' + name AS name FROM sys.types WHERE is_user_defined = 1 ORDER BY name`,
      count: `SELECT COUNT(*) AS n FROM sys.types WHERE is_user_defined = 1`,
    },
    {
      kind: 'full-text index',
      reason: 'Full-text indexes are not migrated.',
      names: `SELECT ${top} OBJECT_SCHEMA_NAME(object_id) + N'.' + OBJECT_NAME(object_id) AS name FROM sys.fulltext_indexes ORDER BY object_id`,
      count: `SELECT COUNT(*) AS n FROM sys.fulltext_indexes`,
    },
  ];
}

export interface MssqlVersion {
  label: string;
  major: number;
  minor: number;
  /** SERVERPROPERTY('EngineEdition'): 5 Azure SQL Database, 8 Managed Instance, 6/11 Synapse, 9 SQL Edge. */
  edition: number;
  azure: boolean;
}

const RELEASE_YEARS: Record<number, string> = { 13: '2016', 14: '2017', 15: '2019', 16: '2022', 17: '2025' };

/** "16.0.4135.4" with EngineEdition 3 → "SQL Server 2022 (16.0.4135.4)"; EngineEdition 5 → "Azure SQL Database". */
export function parseVersion(version: string, edition: number): MssqlVersion {
  const v = String(version ?? '').trim();
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v);
  const major = m ? Number(m[1]) : 0;
  const minor = m ? Number(m[2]) : 0;
  const number = m ? m[0] : 'unknown version';
  const ed = Number.isInteger(edition) ? edition : 0;
  let label: string;
  if (ed === 5) label = 'Azure SQL Database';
  else if (ed === 8) label = `Azure SQL Managed Instance (${number})`;
  else if (ed === 9) label = `Azure SQL Edge (${number})`;
  else label = `SQL Server ${RELEASE_YEARS[major] ? `${RELEASE_YEARS[major]} ` : ''}(${number})`;
  return { label, major, minor, edition: ed, azure: ed === 5 || ed === 8 };
}

/** Synapse (6, 11) and Fabric (12) speak TDS but are not SQL Server databases this migration reads. */
const UNSUPPORTED_EDITIONS = new Set([6, 11, 12]);

export function isSupportedVersion(v: MssqlVersion): boolean {
  if (UNSUPPORTED_EDITIONS.has(v.edition)) return false;
  return v.azure || v.major >= MIN_MSSQL_MAJOR;
}

export const UNSUPPORTED_VERSION =
  'This server version cannot be migrated: SQL Server 2016 or newer, Azure SQL Database or Azure SQL Managed Instance is needed.';
