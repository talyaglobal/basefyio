import { MAX_LISTED_DATABASES } from '../../database-list';

/**
 * Catalogue reads of a PostgreSQL source (plan: migration-sources, section 2(a)). Every query here only reads
 * system catalogues and runs inside a READ ONLY transaction. Supported servers: PostgreSQL 12 and newer
 * (`pg_partition_tree`, `attgenerated`).
 */

/** The migration copies the `public` schema (the table pick and the schema filters work on it). */
export const SOURCE_SCHEMA = 'public';

export const MIN_SOURCE_VERSION_NUM = 120000;

/** The most tables one migration copies; a source with more is refused (one row more is read to tell). */
export const MAX_SOURCE_TABLES = 5000;

/** Objects listed by name under "Not migrated", over all kinds; the rest are counted in one entry per kind. */
export const NOT_MIGRATED_NAMED = 200;

/** The most sequences and extensions read from a source. */
export const MAX_SOURCE_SEQUENCES = 10000;
export const MAX_SOURCE_EXTENSIONS = 1000;

/** The server's version alone: what a validate without a database checks before it lists the databases. */
export const VERSION_SQL = `
  select current_setting('server_version_num')::int as version_num,
         current_setting('server_version') as version`;

/**
 * The databases on the server a person could migrate: ones that accept connections, are not templates, and this
 * login may CONNECT to (so a pick never ends at "permission denied for database"). The size is read only for those
 * (pg_database_size needs CONNECT). One row past the cap is read so a longer list is told apart.
 */
export const DATABASES_SQL = `
  select d.datname as name,
         pg_database_size(d.oid)::bigint as bytes
    from pg_database d
   where d.datallowconn and not d.datistemplate
     and has_database_privilege(d.oid, 'CONNECT')
   order by d.datname
   limit ${MAX_LISTED_DATABASES + 1}`;

/** The same list without sizes, for a server that refuses pg_database_size (a database being dropped meanwhile). */
export const DATABASE_NAMES_SQL = `
  select d.datname as name
    from pg_database d
   where d.datallowconn and not d.datistemplate
     and has_database_privilege(d.oid, 'CONNECT')
   order by d.datname
   limit ${MAX_LISTED_DATABASES + 1}`;

/**
 * Databases a login can reach without naming one: `postgres` (every server has it unless it was dropped), then
 * `template1` (accepts connections on a default install). A validate without a database tries them in order.
 */
export const MAINTENANCE_DATABASES = ['postgres', 'template1'] as const;

export const SUMMARY_SQL = `
  select current_setting('server_version_num')::int as version_num,
         current_setting('server_version') as version,
         current_setting('server_encoding') as encoding,
         current_database() as database,
         pg_database_size(current_database())::bigint as bytes,
         pg_is_in_recovery() as in_recovery,
         coalesce((select r.rolsuper from pg_roles r where r.rolname = current_user), false) as superuser,
         exists (
           select 1
             from pg_class c
             join pg_namespace n on n.oid = c.relnamespace
            where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'
              and c.relkind in ('r', 'p')
              and has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
         ) as table_write`;

/**
 * Base and partitioned tables of `public` that are not partitions themselves and not owned by an extension (an
 * extension brings its own tables). A partitioned table carries its partitions' rows and sizes.
 */
export const TABLES_SQL = `
  select c.relname as name,
         c.relkind::text as kind,
         case
           when c.relkind = 'p' then (
             select sum(greatest(pc.reltuples, 0))::bigint
               from pg_partition_tree(c.oid) t join pg_class pc on pc.oid = t.relid
              where t.isleaf)
           when c.reltuples < 0 then null
           else c.reltuples::bigint
         end as rows,
         case
           when c.relkind = 'p' then (select sum(pg_total_relation_size(t.relid))::bigint from pg_partition_tree(c.oid) t)
           else pg_total_relation_size(c.oid)::bigint
         end as bytes,
         (select count(*) from pg_index i where i.indrelid = c.oid)::int as indexes,
         exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'p') as primary_key,
         (select count(*) from pg_constraint k where k.conrelid = c.oid and k.contype = 'u')::int as uniques,
         coalesce((
           select array_agg(fn.nspname || '.' || fc.relname order by k.conname)
             from pg_constraint k
             join pg_class fc on fc.oid = k.confrelid
             join pg_namespace fn on fn.oid = fc.relnamespace
            where k.conrelid = c.oid and k.contype = 'f'
         ), '{}') as "references",
         case when c.relkind = 'p' then coalesce((
           select array_agg(pc.relname::text order by pc.relname)
             from pg_partition_tree(c.oid) t
             join pg_class pc on pc.oid = t.relid
             join pg_namespace pn on pn.oid = pc.relnamespace
            where t.relid <> c.oid and pn.nspname = 'public'
         ), '{}') else '{}' end as partitions,
         c.relrowsecurity and not pg_has_role(c.relowner, 'USAGE')
           and not coalesce((select r.rolbypassrls from pg_roles r where r.rolname = current_user), false) as rls_filtered
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
     and not exists (
       select 1 from pg_depend d
        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
   order by c.relname
   limit ${MAX_SOURCE_TABLES + 1}`;

/**
 * Columns a COPY carries for one table: generated columns are computed again by the target. Names only: they are
 * quoted here (quoteIdent), never taken already quoted from the source.
 */
export const COPY_COLUMNS_SQL = `
  select array_agg(a.attname::text order by a.attnum) as columns
    from pg_attribute a
   where a.attrelid = to_regclass(format('public.%I', $1::text))
     and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''`;

export const SEQUENCES_SQL = `
  select sequencename as name, last_value::text as last_value
    from pg_sequences
   where schemaname = 'public' and last_value is not null
   limit ${MAX_SOURCE_SEQUENCES}`;

export const EXTENSIONS_SQL = `
  select e.extname as name, n.nspname as schema
    from pg_extension e join pg_namespace n on n.oid = e.extnamespace
   where e.extname <> 'plpgsql'
   order by 1
   limit ${MAX_SOURCE_EXTENSIONS}`;

/**
 * What the source holds outside what this migration brings; each query is read separately and may fail alone. The
 * lists of names stop at NOT_MIGRATED_NAMED rows and carry the full count (`total`) for the rest.
 */
export const NOT_MIGRATED_SQL = {
  roles: `select count(*)::int as n from pg_roles where rolname !~ '^pg_'`,
  schemas: `
    select n.nspname as name,
           count(*) over ()::int as total,
           (select count(*) from pg_class c where c.relnamespace = n.oid and c.relkind in ('r', 'p') and not c.relispartition)::int as tables
      from pg_namespace n
     where n.nspname not in ('public', 'information_schema') and n.nspname !~ '^pg_'
       and not exists (
         select 1 from pg_depend d
          where d.classid = 'pg_namespace'::regclass and d.objid = n.oid and d.deptype = 'e')
     order by 1
     limit ${NOT_MIGRATED_NAMED}`,
  largeObjects: `select count(*)::int as n from pg_largeobject_metadata`,
  foreignTables: `
    select c.relname as name, count(*) over ()::int as total from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'f' order by 1 limit ${NOT_MIGRATED_NAMED}`,
  functions: `
    select p.proname as name, l.lanname as language, count(*) over ()::int as total
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_language l on l.oid = p.prolang
     where n.nspname = 'public' and l.lanname not in ('sql', 'plpgsql')
       and not exists (
         select 1 from pg_depend d
          where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     order by 1
     limit ${NOT_MIGRATED_NAMED}`,
  policies: `
    select tablename || '.' || policyname as name, count(*) over ()::int as total
      from pg_policies
     where schemaname = 'public' and not (roles <@ array['public']::name[])
     order by 1
     limit ${NOT_MIGRATED_NAMED}`,
  eventTriggers: `select count(*)::int as n from pg_event_trigger`,
  publications: `select count(*)::int as n from pg_publication`,
} as const;

/** "PostgreSQL 16.4" from `server_version` ("16.4 (Debian 16.4-1.pgdg120+1)"). Never more than the number. */
export function versionLabel(serverVersion: unknown, versionNum: number): string {
  const m = /^(\d+(?:\.\d+)?)/.exec(String(serverVersion ?? ''));
  if (m) return `PostgreSQL ${m[1]}`;
  return `PostgreSQL ${Math.floor(versionNum / 10000)}`;
}
