import { OpenApiColumn, OpenApiFunction, buildOpenApi } from './openapi';

const col = (table: string, column: string, dataType: string, extra: Partial<OpenApiColumn> = {}): OpenApiColumn => ({
  table,
  tableType: 'BASE TABLE',
  column,
  dataType,
  udtName: dataType,
  nullable: true,
  hasDefault: false,
  primaryKey: false,
  ...extra,
});

describe('buildOpenApi (#442)', () => {
  const doc: any = buildOpenApi(
    [
      col('orders', 'id', 'uuid', { nullable: false, hasDefault: true, primaryKey: true }),
      col('orders', 'total', 'numeric', { nullable: false }),
      col('orders', 'paid', 'boolean'),
      col('orders', 'meta', 'jsonb'),
      col('orders', 'tags', 'ARRAY', { udtName: '_text' }),
      col('orders', 'status', 'USER-DEFINED', { udtName: 'order_status' }),
      col('authors', 'id', 'integer', { nullable: false, primaryKey: true }),
    ],
    { basePath: '/rest/v1', host: 'h' },
  );

  it('describes each table with PostgREST type mapping', () => {
    const p = doc.definitions.orders.properties;
    expect(p.id).toMatchObject({ type: 'string', format: 'uuid', description: expect.stringContaining('<pk/>') });
    expect(p.total).toEqual({ type: 'number', format: 'numeric' });
    expect(p.paid).toEqual({ type: 'boolean', format: 'boolean' });
    expect(p.meta).toEqual({ format: 'jsonb' });
    expect(p.tags).toEqual({ type: 'array', format: 'text[]', items: { type: 'string' } });
    expect(p.status).toEqual({ type: 'string', format: 'order_status' });
    // Required: not null and no default.
    expect(doc.definitions.orders.required).toEqual(['total']);
    expect(doc.definitions.authors.required).toEqual(['id']);
  });

  it('lists the operations of every table, sorted, with row filters per column', () => {
    expect(Object.keys(doc.paths)).toEqual(['/', '/authors', '/orders']);
    expect(Object.keys(doc.paths['/orders'])).toEqual(['get', 'post', 'patch', 'delete']);
    expect(doc.paths['/orders'].get.parameters).toContainEqual({ $ref: '#/parameters/rowFilter.orders.total' });
    expect(doc.parameters['rowFilter.orders.total']).toMatchObject({ name: 'total', in: 'query', format: 'numeric' });
    expect(doc.parameters['body.orders'].schema).toEqual({ $ref: '#/definitions/orders' });
    expect(doc).toMatchObject({ swagger: '2.0', basePath: '/rest/v1', host: 'h', schemes: ['https'] });
  });

  it('an empty schema still answers a valid document', () => {
    const empty: any = buildOpenApi([], { basePath: '/rest/v1' });
    expect(empty.definitions).toEqual({});
    expect(Object.keys(empty.paths)).toEqual(['/']);
  });
});

describe('buildOpenApi functions (#442)', () => {
  const fn = (name: string, extra: Partial<OpenApiFunction> = {}): OpenApiFunction => ({
    name,
    definer: false,
    volatility: 'v',
    argnames: [],
    argmodes: [],
    argtypes: [],
    pronargdefaults: 0,
    ...extra,
  });
  const doc: any = buildOpenApi([], {
    basePath: '/rest/v1',
    functions: [
      fn('add', { argnames: ['a', 'b'], argtypes: ['integer', 'integer'], pronargdefaults: 1, volatility: 'i', description: 'Adds.' }),
      fn('search', { argnames: ['q'], argtypes: ['text'], volatility: 's' }),
      fn('search', { argnames: ['q', 'tags'], argtypes: ['text', 'text[]'], volatility: 's' }),
      fn('touch', { argnames: ['id', 'out_at'], argmodes: ['i', 'o'], argtypes: ['uuid'] }),
      fn('ingest', { argnames: [], argtypes: ['jsonb'] }),
      fn('admin_only', { definer: true }),
      fn('positional', { argtypes: ['integer'] }),
      fn('Bad-Name'),
    ],
  });

  it('lists each callable function under /rpc/<name>, sorted, beside the tables', () => {
    expect(Object.keys(doc.paths)).toEqual(['/', '/rpc/add', '/rpc/admin_only', '/rpc/ingest', '/rpc/search', '/rpc/touch']);
  });

  it('describes the arguments as the POST body, required unless they have a default', () => {
    const body = doc.paths['/rpc/add'].post.parameters[0];
    expect(body).toMatchObject({ name: 'args', in: 'body', required: true });
    expect(body.schema).toEqual({
      type: 'object',
      required: ['a'],
      properties: { a: { format: 'integer', type: 'integer' }, b: { format: 'integer', type: 'integer' } },
    });
    expect(doc.paths['/rpc/add'].post.description).toBe('Adds.');
    expect(doc.paths['/rpc/add'].post.produces).toContain('text/csv');
    expect(doc.paths['/rpc/add'].post.tags).toEqual(['(rpc) add']);
  });

  it('merges overloads: every argument, required only where every overload requires it', () => {
    const schema = doc.paths['/rpc/search'].post.parameters[0].schema;
    expect(schema.required).toEqual(['q']);
    expect(schema.properties.tags).toEqual({ format: 'text[]', type: 'array', items: { type: 'string' } });
  });

  it('lists GET only for STABLE or IMMUTABLE functions, with the arguments as query parameters', () => {
    expect(doc.paths['/rpc/add'].get.parameters).toEqual([
      { name: 'a', in: 'query', required: true, type: 'integer', format: 'integer' },
      { name: 'b', in: 'query', required: false, type: 'integer', format: 'integer' },
    ]);
    expect(doc.paths['/rpc/touch'].get).toBeUndefined();
    expect(doc.paths['/rpc/ingest'].get).toBeUndefined();
  });

  it('names only input parameters, takes a single JSON parameter as the whole body, and flags SECURITY DEFINER', () => {
    expect(Object.keys(doc.paths['/rpc/touch'].post.parameters[0].schema.properties)).toEqual(['id']);
    expect(doc.paths['/rpc/ingest'].post.parameters[0].schema).toMatchObject({ type: 'object', properties: {} });
    expect(doc.paths['/rpc/admin_only'].post.description).toMatch(/SECURITY DEFINER/);
  });
});
