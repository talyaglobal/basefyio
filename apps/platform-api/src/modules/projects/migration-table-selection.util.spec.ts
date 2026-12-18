import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ImportSupabaseDto, ValidateSupabaseDto } from './dto/import-supabase.dto';
import {
  filterSchemaStatements,
  foreignKeyTarget,
  MAX_SELECTED_TABLES,
  parseTableSelection,
  schemaStatementTable,
  sourceTablesFromCatalogRows,
  sourceTablesFromOpenApi,
} from './migration-table-selection.util';

describe('parseTableSelection', () => {
  it('means every table when no list is given (older clients)', () => {
    expect(parseTableSelection(undefined)).toBeNull();
    expect(parseTableSelection(null)).toBeNull();
  });

  it('returns the picked public table names', () => {
    expect([...parseTableSelection(['public.users', 'public.orders', 'public.users'])!]).toEqual(['users', 'orders']);
  });

  it('refuses an empty pick, a schema the import does not read, and names that are not identifiers', () => {
    expect(() => parseTableSelection([])).toThrow(/at least one table/);
    expect(() => parseTableSelection(['auth.users'])).toThrow(/public schema/);
    expect(() => parseTableSelection(['users'])).toThrow(/schema\.table/);
    expect(() => parseTableSelection(['public.users; drop table x'])).toThrow(/schema\.table/);
    expect(() => parseTableSelection(['public."quoted"'])).toThrow(/schema\.table/);
    expect(() => parseTableSelection([`public.${'a'.repeat(64)}`])).toThrow(/schema\.table/);
  });

  it('bounds the length of a pick', () => {
    const many = Array.from({ length: MAX_SELECTED_TABLES + 1 }, (_, i) => `public.t${i}`);
    expect(() => parseTableSelection(many)).toThrow(/At most/);
  });
});

describe('schemaStatementTable / foreignKeyTarget', () => {
  it.each([
    ['CREATE TABLE public.users (id integer);', 'users'],
    ['CREATE TABLE public."Order Items" (id integer);', 'Order Items'],
    ['ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);', 'users'],
    ['ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;', 'users'],
    ['CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email);', 'users'],
    ['CREATE INDEX idx ON ONLY public.events USING btree (at);', 'events'],
    ['CREATE POLICY "read own" ON public.users FOR SELECT USING (true);', 'users'],
    ['CREATE TRIGGER t BEFORE INSERT ON public.users FOR EACH ROW EXECUTE FUNCTION public.f();', 'users'],
    ['ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;', 'users'],
  ])('%s belongs to %s', (sql, table) => {
    expect(schemaStatementTable(sql)).toBe(table);
  });

  it.each([
    'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ select 1 $$;',
    'CREATE TYPE public.mood AS ENUM (\'ok\');',
    'CREATE VIEW public.v AS SELECT 1;',
    'CREATE SEQUENCE public.users_id_seq START WITH 1;',
  ])('%s belongs to no single table', (sql) => {
    expect(schemaStatementTable(sql)).toBeNull();
  });

  it('reads the referenced table of a foreign key', () => {
    expect(
      foreignKeyTarget('ALTER TABLE ONLY public.orders ADD CONSTRAINT o_fk FOREIGN KEY (user_id) REFERENCES public.users(id);'),
    ).toBe('users');
    expect(foreignKeyTarget('ALTER TABLE ONLY public.orders ADD CONSTRAINT o_pkey PRIMARY KEY (id);')).toBeNull();
  });
});

describe('filterSchemaStatements', () => {
  const DUMP = [
    'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ select 1 $$;',
    'CREATE TABLE public.users (id integer);',
    'CREATE TABLE public.orders (id integer, user_id integer);',
    'CREATE TABLE public.logs (id integer, order_id integer);',
    'CREATE INDEX orders_user ON public.orders USING btree (user_id);',
    'ALTER TABLE ONLY public.orders ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id);',
    'ALTER TABLE ONLY public.logs ADD CONSTRAINT logs_order_fk FOREIGN KEY (order_id) REFERENCES public.orders(id);',
  ];

  it('keeps everything without a pick', () => {
    expect(filterSchemaStatements(DUMP, null).kept).toEqual(DUMP);
  });

  it('keeps the picked tables with their indexes and keys, and statements of no single table', () => {
    const out = filterSchemaStatements(DUMP, new Set(['users', 'orders']));
    expect(out.kept).toEqual([DUMP[0], DUMP[1], DUMP[2], DUMP[4], DUMP[5]]);
    expect(out.skipped).toBe(2);
    expect(out.droppedForeignKeys).toEqual([]);
  });

  it('leaves out a key to a table that was not picked, and says which', () => {
    const out = filterSchemaStatements(DUMP, new Set(['orders']));
    expect(out.kept).toEqual([DUMP[0], DUMP[2], DUMP[4]]);
    expect(out.droppedForeignKeys).toEqual([{ from: 'orders', to: 'users' }]);
  });
});

describe('source table listing', () => {
  it('reads names, keys and foreign keys from the API description', () => {
    const openApi = {
      paths: { '/users': { get: {}, post: {} }, '/orders': { get: {}, post: {} }, '/v_report': { get: {} }, '/rpc/f': { post: {} } },
      definitions: {
        users: { properties: { id: { description: 'Note:\nThis is a Primary Key.<pk/>' } } },
        orders: {
          properties: {
            id: { description: 'Note:\nThis is a Primary Key.<pk/>' },
            user_id: { description: "Note:\nThis is a Foreign Key to `users.id`.<fk table='users' column='id'/>" },
          },
        },
      },
    };
    const tables = sourceTablesFromOpenApi(openApi, (d) => /<pk\/>/.test(String(d)));
    expect(tables.map((t) => t.name)).toEqual(['orders', 'users']);
    expect(tables[0]).toEqual({
      schema: 'public', name: 'orders', rows: null, indexes: null, primaryKey: true, uniques: null, references: ['public.users'],
    });
  });

  it('maps catalogue rows, keeping an unknown estimate unknown', () => {
    expect(
      sourceTablesFromCatalogRows([
        { schema: 'public', name: 'orders', rows: '1200', indexes: 3, primary_key: true, uniques: 1, references: ['public.users', 'auth.users'] },
        { schema: 'public', name: 'fresh', rows: null, indexes: 0, primary_key: false, uniques: 0, references: null },
      ]),
    ).toEqual([
      { schema: 'public', name: 'orders', rows: 1200, indexes: 3, primaryKey: true, uniques: 1, references: ['public.users', 'auth.users'] },
      { schema: 'public', name: 'fresh', rows: null, indexes: 0, primaryKey: false, uniques: 0, references: [] },
    ]);
  });
});

describe('ImportSupabaseDto.tables', () => {
  const base = { supabaseUrl: 'https://abc.supabase.co', serviceRoleKey: 'k', name: 'proj', teamId: 't' };
  const errorsFor = async (extra: Record<string, unknown>) =>
    (await validate(plainToInstance(ImportSupabaseDto, { ...base, ...extra }))).map((e) => e.property);

  it('is optional', async () => {
    expect(await errorsFor({})).toEqual([]);
  });

  it('accepts schema.table names', async () => {
    expect(await errorsFor({ tables: ['public.users', 'public.order_items'] })).toEqual([]);
  });

  it('refuses an empty list, a non-list and names that are not identifiers', async () => {
    expect(await errorsFor({ tables: [] })).toEqual(['tables']);
    expect(await errorsFor({ tables: 'public.users' })).toEqual(['tables']);
    expect(await errorsFor({ tables: ['public.users;drop'] })).toEqual(['tables']);
    expect(await errorsFor({ tables: [42] })).toEqual(['tables']);
  });

  it('bounds the list', async () => {
    const many = Array.from({ length: MAX_SELECTED_TABLES + 1 }, (_, i) => `public.t${i}`);
    expect(await errorsFor({ tables: many })).toEqual(['tables']);
  });
});

describe('ValidateSupabaseDto', () => {
  it('takes an optional database password', async () => {
    const ok = plainToInstance(ValidateSupabaseDto, { supabaseUrl: 'https://abc.supabase.co', serviceRoleKey: 'k', databasePassword: 'pw' });
    expect(await validate(ok)).toEqual([]);
    const bad = plainToInstance(ValidateSupabaseDto, { supabaseUrl: 'https://abc.supabase.co', serviceRoleKey: 'k', databasePassword: 7 });
    expect((await validate(bad)).map((e) => e.property)).toEqual(['databasePassword']);
  });
});
