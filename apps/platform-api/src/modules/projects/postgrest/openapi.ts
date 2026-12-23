/**
 * The OpenAPI (Swagger 2.0) description PostgREST serves at the root of the REST API (#442):
 * one definition per table or view, with its columns, and the read / insert / update / delete
 * operations of each. Tools that read a project's schema from `GET /rest/v1/` find it here.
 *
 * Built from information_schema as the requesting role sees it, so only objects that role has
 * privileges on are listed. Functions are listed under `/rpc/<name>` when the role may execute
 * them; a call still goes through the same checks as any other (SECURITY DEFINER guard, grants).
 */

import { inputNames, type FunctionMeta } from './rpc';

/** A function of the schema as {@link OPENAPI_FUNCTIONS_SQL} returns it. */
export interface OpenApiFunction extends Pick<FunctionMeta, 'argnames' | 'argmodes' | 'argtypes' | 'pronargdefaults' | 'definer'> {
  name: string;
  /** `provolatile`: i (immutable), s (stable), v (volatile). */
  volatility: string;
  description?: string | null;
}

/**
 * SQL for {@link OpenApiFunction} rows of one schema ($1): plain functions the requesting role may
 * execute. Trigger and other internal-type functions and functions an extension owns (pgcrypto,
 * pg_trgm installed in the schema) are left out: they cannot be called over REST.
 */
export const OPENAPI_FUNCTIONS_SQL = `
SELECT p.proname AS "name",
       p.prosecdef AS "definer",
       p.provolatile AS "volatility",
       COALESCE(array_to_json(p.proargnames), '[]'::json) AS "argnames",
       COALESCE(array_to_json(p.proargmodes), '[]'::json) AS "argmodes",
       COALESCE((SELECT array_to_json(array_agg(format_type(u.o, NULL) ORDER BY u.n))
                   FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS u(o, n)), '[]'::json) AS "argtypes",
       p.pronargdefaults::int AS "pronargdefaults",
       obj_description(p.oid, 'pg_proc') AS "description"
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = $1
   AND p.prokind = 'f'
   AND has_function_privilege(p.oid, 'EXECUTE')
   AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype, 'internal'::regtype,
                            'language_handler'::regtype, 'fdw_handler'::regtype,
                            'index_am_handler'::regtype, 'tsm_handler'::regtype)
   AND NOT ('internal'::regtype::oid = ANY (p.proargtypes::oid[]))
   AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
 ORDER BY p.proname, p.pronargs`;

export interface OpenApiColumn {
  table: string;
  tableType: string; // 'BASE TABLE' | 'VIEW' | ...
  column: string;
  dataType: string; // information_schema.columns.data_type
  udtName: string;
  nullable: boolean;
  hasDefault: boolean;
  primaryKey: boolean;
}

/** SQL for {@link OpenApiColumn} rows of one schema ($1). */
export const OPENAPI_COLUMNS_SQL = `
SELECT c.table_name AS "table",
       t.table_type AS "tableType",
       c.column_name AS "column",
       c.data_type AS "dataType",
       c.udt_name AS "udtName",
       (c.is_nullable = 'YES') AS "nullable",
       (c.column_default IS NOT NULL OR c.is_identity = 'YES' OR c.is_generated = 'ALWAYS') AS "hasDefault",
       EXISTS (
         SELECT 1
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage k
             ON k.constraint_schema = tc.constraint_schema AND k.constraint_name = tc.constraint_name
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND tc.table_schema = c.table_schema AND tc.table_name = c.table_name
            AND k.column_name = c.column_name
       ) AS "primaryKey"
  FROM information_schema.columns c
  JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
 WHERE c.table_schema = $1
 ORDER BY c.table_name, c.ordinal_position`;

const INTEGER = new Set(['smallint', 'integer', 'bigint']);
const NUMBER = new Set(['numeric', 'real', 'double precision']);

/** A column as a Swagger 2.0 schema property, the way PostgREST maps types. */
function property(col: OpenApiColumn): Record<string, unknown> {
  const format = col.dataType === 'USER-DEFINED' ? col.udtName : col.dataType;
  const prop: Record<string, unknown> = { format };
  if (INTEGER.has(col.dataType)) prop.type = 'integer';
  else if (NUMBER.has(col.dataType)) prop.type = 'number';
  else if (col.dataType === 'boolean') prop.type = 'boolean';
  else if (col.dataType === 'json' || col.dataType === 'jsonb') {
    // Any JSON value: no type, as PostgREST.
  } else if (col.dataType === 'ARRAY') {
    prop.type = 'array';
    prop.items = { type: 'string' };
    prop.format = col.udtName.replace(/^_/, '') + '[]';
  } else prop.type = 'string';
  if (col.primaryKey) prop.description = 'Note:\nThis is a Primary Key.<pk/>';
  return prop;
}

/** A function argument (its `format_type`) as a Swagger 2.0 schema property. */
function argProperty(type: string): Record<string, unknown> {
  if (type.endsWith('[]')) return { format: type, type: 'array', items: { type: 'string' } };
  const base = type.replace(/\(.*\)$/, '');
  if (INTEGER.has(base)) return { format: type, type: 'integer' };
  if (NUMBER.has(base)) return { format: type, type: 'number' };
  if (base === 'boolean') return { format: type, type: 'boolean' };
  if (base === 'json' || base === 'jsonb') return { format: type };
  return { format: type, type: 'string' };
}

/** Names an rpc call can carry: the route and the argument binding accept only these. */
const CALLABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface RpcArgs {
  properties: Record<string, Record<string, unknown>>;
  /** Required by every overload. */
  required: string[];
  /** The single JSON parameter takes the whole body (`params=single-object`). */
  singleJson: boolean;
}

/**
 * The arguments of a function's overloads together: every argument any overload names, required
 * only when every overload requires it. Null when no overload can be called over REST (an unnamed
 * argument other than a single JSON one).
 */
function rpcArgs(overloads: OpenApiFunction[]): RpcArgs | null {
  const properties: Record<string, Record<string, unknown>> = {};
  let required: Set<string> | null = null;
  let singleJson = false;
  let callable = 0;
  for (const fn of overloads) {
    const types = fn.argtypes ?? [];
    const named = inputNames({ signature: fn.name, definer: fn.definer, argnames: fn.argnames, argmodes: fn.argmodes });
    // `proargnames` is empty when no parameter is named: one input per type, all unnamed.
    const inputs = types.map((_, i) => named[i] ?? '');
    if (inputs.length === 1 && !inputs[0] && (types[0] === 'json' || types[0] === 'jsonb')) {
      singleJson = true;
      callable++;
      required = new Set();
      continue;
    }
    if (inputs.some((n) => !n || !CALLABLE_NAME.test(n))) continue;
    callable++;
    const nRequired = Math.max(0, inputs.length - Number(fn.pronargdefaults ?? 0));
    inputs.forEach((n, i) => {
      if (!properties[n]) properties[n] = argProperty(types[i] ?? 'text');
    });
    const mine = new Set(inputs.slice(0, nRequired));
    required = required ? new Set([...required].filter((n) => mine.has(n))) : mine;
  }
  if (callable === 0) return null;
  return { properties, required: [...(required ?? [])], singleJson };
}

/** The `/rpc/<name>` path of one function (all its overloads), as PostgREST describes it. */
function rpcPath(name: string, overloads: OpenApiFunction[]): Record<string, unknown> | null {
  const args = rpcArgs(overloads);
  if (!args) return null;
  const tags = [`(rpc) ${name}`];
  const notes = overloads.map((f) => f.description).find((d) => typeof d === 'string' && d.trim());
  const definer = overloads.some((f) => f.definer);
  const description = [
    notes ?? '',
    definer
      ? 'SECURITY DEFINER: callable with the secret key or a signed-in user; the anon key only when EXECUTE is granted to anon and revoked from PUBLIC.'
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const body = {
    name: 'args',
    in: 'body',
    required: true,
    schema: {
      type: 'object',
      ...(args.required.length ? { required: args.required } : {}),
      properties: args.properties,
      ...(args.singleJson ? { description: 'The whole body is passed as the single JSON parameter.' } : {}),
    },
  };
  const produces = ['application/json', 'application/vnd.pgrst.object+json', 'text/csv'];
  const path: Record<string, unknown> = {
    post: {
      parameters: [body, ref('preferParams')],
      produces,
      responses: { '200': { description: 'OK' } },
      tags,
      ...(description ? { description } : {}),
    },
  };
  // GET runs in a read-only transaction: listed for functions declared STABLE or IMMUTABLE only.
  if (!args.singleJson && overloads.every((f) => f.volatility === 's' || f.volatility === 'i')) {
    path.get = {
      parameters: Object.entries(args.properties).map(([n, p]) => ({
        name: n,
        in: 'query',
        required: args.required.includes(n),
        type: p.type === 'array' ? 'string' : (p.type ?? 'string'),
        format: p.format,
      })),
      produces,
      responses: { '200': { description: 'OK' } },
      tags,
      ...(description ? { description } : {}),
    };
  }
  return path;
}

const ref = (name: string) => ({ $ref: `#/parameters/${name}` });

const COMMON_PARAMETERS: Record<string, Record<string, unknown>> = {
  preferParams: { name: 'Prefer', in: 'header', type: 'string', enum: ['params=single-object'], description: 'Preference' },
  preferReturn: { name: 'Prefer', in: 'header', type: 'string', enum: ['return=representation', 'return=minimal', 'return=none'], description: 'Preference' },
  preferCount: { name: 'Prefer', in: 'header', type: 'string', enum: ['count=none'], description: 'Preference' },
  preferPost: {
    name: 'Prefer',
    in: 'header',
    type: 'string',
    enum: ['return=representation', 'return=minimal', 'return=none', 'resolution=ignore-duplicates', 'resolution=merge-duplicates'],
    description: 'Preference',
  },
  select: { name: 'select', in: 'query', type: 'string', description: 'Filtering Columns' },
  on_conflict: { name: 'on_conflict', in: 'query', type: 'string', description: 'On Conflict' },
  order: { name: 'order', in: 'query', type: 'string', description: 'Ordering' },
  range: { name: 'Range', in: 'header', type: 'string', description: 'Limiting and Pagination' },
  rangeUnit: { name: 'Range-Unit', in: 'header', type: 'string', default: 'items', description: 'Limiting and Pagination' },
  offset: { name: 'offset', in: 'query', type: 'string', description: 'Limiting and Pagination' },
  limit: { name: 'limit', in: 'query', type: 'string', description: 'Limiting and Pagination' },
};

export function buildOpenApi(
  columns: OpenApiColumn[],
  opts: { host?: string; basePath: string; schemes?: string[]; version?: string; functions?: OpenApiFunction[] },
): Record<string, unknown> {
  const tables = new Map<string, OpenApiColumn[]>();
  for (const c of columns) {
    const list = tables.get(c.table) ?? [];
    list.push(c);
    tables.set(c.table, list);
  }

  const definitions: Record<string, unknown> = {};
  const parameters: Record<string, unknown> = { ...COMMON_PARAMETERS };
  const paths: Record<string, unknown> = {
    '/': {
      get: {
        produces: ['application/openapi+json', 'application/json'],
        responses: { '200': { description: 'OK' } },
        summary: 'OpenAPI description (this document)',
        tags: ['Introspection'],
      },
    },
  };

  for (const [table, cols] of [...tables.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const required = cols.filter((c) => !c.nullable && !c.hasDefault).map((c) => c.column);
    definitions[table] = {
      ...(required.length ? { required } : {}),
      properties: Object.fromEntries(cols.map((c) => [c.column, property(c)])),
      type: 'object',
    };
    parameters[`body.${table}`] = { name: table, in: 'body', required: false, schema: { $ref: `#/definitions/${table}` }, description: table };
    const rowFilters = cols.map((c) => {
      const name = `rowFilter.${table}.${c.column}`;
      parameters[name] = { name: c.column, in: 'query', required: false, type: 'string', format: property(c).format };
      return ref(name);
    });
    const tags = [table];
    const ok = { description: 'OK', schema: { items: { $ref: `#/definitions/${table}` }, type: 'array' } };
    const path: Record<string, unknown> = {
      get: {
        parameters: [...rowFilters, ref('select'), ref('order'), ref('range'), ref('rangeUnit'), ref('offset'), ref('limit'), ref('preferCount')],
        responses: { '200': ok, '206': { description: 'Partial Content' } },
        tags,
      },
    };
    // Views may or may not be writable; PostgREST lists the write operations when the role may use them.
    path.post = {
      parameters: [ref(`body.${table}`), ref('select'), ref('preferPost')],
      responses: { '201': { description: 'Created' } },
      tags,
    };
    path.patch = {
      parameters: [...rowFilters, ref(`body.${table}`), ref('preferReturn')],
      responses: { '204': { description: 'No Content' } },
      tags,
    };
    path.delete = {
      parameters: [...rowFilters, ref('preferReturn')],
      responses: { '204': { description: 'No Content' } },
      tags,
    };
    paths[`/${table}`] = path;
  }

  const byName = new Map<string, OpenApiFunction[]>();
  for (const fn of opts.functions ?? []) {
    if (!CALLABLE_NAME.test(fn.name)) continue;
    const list = byName.get(fn.name) ?? [];
    list.push(fn);
    byName.set(fn.name, list);
  }
  for (const [name, overloads] of [...byName.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const path = rpcPath(name, overloads);
    if (path) paths[`/rpc/${name}`] = path;
  }

  return {
    swagger: '2.0',
    info: {
      description: 'REST API of a basefyio project, generated from its database schema.',
      title: 'basefyio REST API',
      version: opts.version ?? '1',
    },
    ...(opts.host ? { host: opts.host } : {}),
    basePath: opts.basePath,
    schemes: opts.schemes ?? ['https'],
    consumes: ['application/json', 'application/vnd.pgrst.object+json;nulls=stripped', 'application/vnd.pgrst.object+json'],
    produces: ['application/json', 'application/vnd.pgrst.object+json;nulls=stripped', 'application/vnd.pgrst.object+json', 'text/csv'],
    paths,
    definitions,
    parameters,
  };
}
