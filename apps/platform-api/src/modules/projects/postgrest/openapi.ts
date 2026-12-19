/**
 * The OpenAPI (Swagger 2.0) description PostgREST serves at the root of the REST API (#442):
 * one definition per table or view, with its columns, and the read / insert / update / delete
 * operations of each. Tools that read a project's schema from `GET /rest/v1/` find it here.
 *
 * Built from information_schema as the requesting role sees it, so only objects that role has
 * privileges on are listed. Functions (`/rpc/...`) are not described yet.
 */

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
  opts: { host?: string; basePath: string; schemes?: string[]; version?: string },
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
