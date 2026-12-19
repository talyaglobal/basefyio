import { OpenApiColumn, buildOpenApi } from './openapi';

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
