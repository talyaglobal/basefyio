import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ImportSupabaseDto, ValidateSupabaseDto } from './dto/import-supabase.dto';
import { isDeferredStatement } from '../source-migration/targets/relational-target';
import { makeIdempotent, referencesAuthUsers } from './supabase-schema-dump.util';
import {
  filterSchemaObjects,
  filterSchemaStatements,
  foreignKeyTarget,
  MAX_SELECTED_TABLES,
  parseTableSelection,
  schemaObjectOptions,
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

describe('filterSchemaObjects', () => {
  // Statements as pg_dump writes them, already split.
  const createTable = `CREATE TABLE public.orders (
    id bigint NOT NULL,
    user_id uuid,
    "Customer Id" bigint,
    sku text
);`;
  const primaryKey = `ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);`;
  const uniqueConstraint = `ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_sku_key UNIQUE (sku);`;
  const uniqueIndex = 'CREATE UNIQUE INDEX orders_lower_sku_idx ON public.orders USING btree (lower(sku));';
  const plainIndex = 'CREATE INDEX orders_user_id_idx ON public.orders USING btree (user_id);';
  const quotedIndex = 'CREATE INDEX "Orders By Customer" ON public.orders USING btree ("Customer Id") WHERE ("Customer Id" IS NOT NULL);';
  const partitionedIndex = 'CREATE INDEX events_at_idx ON ONLY public.events USING btree (at);';
  const partitionIndex = 'CREATE INDEX events_2026_at_idx ON public.events_2026 USING btree (at);';
  const attach = 'ALTER INDEX public.events_at_idx ATTACH PARTITION public.events_2026_at_idx;';
  const indexComment = "COMMENT ON INDEX public.orders_user_id_idx IS 'lookup by user';";
  const foreignKey = `ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;`;
  const quotedForeignKey = `ALTER TABLE ONLY "public"."Order Items"
    ADD CONSTRAINT "Order Items_order_fkey" FOREIGN KEY (order_id) REFERENCES public.orders(id) NOT VALID;`;
  const partitionedForeignKey = `ALTER TABLE public.events
    ADD CONSTRAINT events_user_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id);`;
  const keyComment = "COMMENT ON CONSTRAINT orders_user_id_fkey ON public.orders IS 'owner';";
  const check = `ALTER TABLE public.orders
    ADD CONSTRAINT orders_note_check CHECK ((sku <> 'FOREIGN KEY'::text)) NOT VALID;`;
  const trigger = 'CREATE TRIGGER orders_touch BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.touch();';
  const policy = 'CREATE POLICY "own orders" ON public.orders USING ((user_id = auth.uid()));';

  const dump = [
    createTable, primaryKey, uniqueConstraint, uniqueIndex, plainIndex, quotedIndex, partitionedIndex,
    partitionIndex, attach, indexComment, foreignKey, quotedForeignKey, partitionedForeignKey, keyComment,
    check, trigger, policy,
  ];
  const always = [createTable, primaryKey, uniqueConstraint, uniqueIndex, check, trigger, policy];
  const indexes = [plainIndex, quotedIndex, partitionedIndex, partitionIndex, attach, indexComment];
  const foreignKeys = [foreignKey, quotedForeignKey, partitionedForeignKey, keyComment];

  it('keeps everything when both are on', () => {
    const r = filterSchemaObjects(dump, { includeIndexes: true, includeForeignKeys: true });
    expect(r).toEqual({ kept: dump, skippedIndexes: 0, skippedForeignKeys: 0 });
  });

  it('leaves out non-unique indexes (and their attaches and comments) when indexes are off', () => {
    const r = filterSchemaObjects(dump, { includeIndexes: false, includeForeignKeys: true });
    expect(r.kept).toEqual(dump.filter((s) => !indexes.includes(s)));
    expect(r.skippedIndexes).toBe(4);
    expect(r.skippedForeignKeys).toBe(0);
  });

  it('leaves out foreign keys (ONLY, quoted, multi-line, NOT VALID) when foreign keys are off', () => {
    const r = filterSchemaObjects(dump, { includeIndexes: true, includeForeignKeys: false });
    expect(r.kept).toEqual(dump.filter((s) => !foreignKeys.includes(s)));
    expect(r.skippedIndexes).toBe(0);
    expect(r.skippedForeignKeys).toBe(3);
  });

  it('keeps primary keys, unique constraints, unique indexes, checks, triggers and policies with both off', () => {
    const r = filterSchemaObjects(dump, { includeIndexes: false, includeForeignKeys: false });
    expect(r.kept).toEqual(always);
    expect(r.skippedIndexes).toBe(4);
    expect(r.skippedForeignKeys).toBe(3);
  });

  it('drops a follow-up that comes before its index', () => {
    const r = filterSchemaObjects([attach, partitionedIndex, partitionIndex], { includeIndexes: false, includeForeignKeys: true });
    expect(r.kept).toEqual([]);
  });

  it('works on what the table pick kept', () => {
    const picked = filterSchemaStatements(dump, new Set(['orders']));
    const r = filterSchemaObjects(picked.kept, { includeIndexes: false, includeForeignKeys: false });
    expect(r.kept).toContain(primaryKey);
    expect(r.kept).not.toContain(foreignKey);
    expect(r.kept).not.toContain(plainIndex);
  });
});

describe('ImportSupabaseDto schema object options', () => {
  const base = { supabaseUrl: 'https://abc.supabase.co', serviceRoleKey: 'k', name: 'proj', teamId: 't' };
  const dto = (extra: Record<string, unknown>) => plainToInstance(ImportSupabaseDto, { ...base, ...extra });

  it('copies both when the fields are absent (older clients)', async () => {
    const body = dto({});
    expect(await validate(body)).toEqual([]);
    expect(schemaObjectOptions(body)).toEqual({ includeIndexes: true, includeForeignKeys: true });
    expect(schemaObjectOptions(undefined)).toEqual({ includeIndexes: true, includeForeignKeys: true });
  });

  it('honours an explicit choice', async () => {
    const body = dto({ includeIndexes: false, includeForeignKeys: true });
    expect(await validate(body)).toEqual([]);
    expect(schemaObjectOptions(body)).toEqual({ includeIndexes: false, includeForeignKeys: true });
    expect(schemaObjectOptions(dto({ includeForeignKeys: false }))).toEqual({ includeIndexes: true, includeForeignKeys: false });
  });

  it('refuses values that are not booleans', async () => {
    const errors = await validate(dto({ includeIndexes: 'no', includeForeignKeys: 0 }));
    expect(errors.map((e) => e.property).sort()).toEqual(['includeForeignKeys', 'includeIndexes']);
  });
});

describe('statement classification cost', () => {
  const MB = 1024 * 1024;
  const fill = (unit: string) => unit.repeat(Math.ceil(MB / unit.length));
  const statements = [
    `ALTER TABLE ONLY public.t ADD CONSTRAINT c CHECK (x <> '${fill('ADD CONSTRAINT ')}');`,
    `ALTER TABLE ONLY public.t ADD CONSTRAINT c CHECK (x <> '${fill('FOREIGN KEY REFERENCES ')}');`,
    `ALTER TABLE ONLY public.t ADD CONSTRAINT c FOREIGN KEY (${fill('a, ')}) REFERENCES auth.users(id);`,
    `ALTER TABLE "${fill('""')}`,
    `CREATE INDEX i${fill(' ')}`,
    `CREATE INDEX i ${fill('ON ')}`,
    `CREATE TRIGGER t ${fill('ON x ')}`,
    `COMMENT ON CONSTRAINT ${fill('c ON ')}`,
    `ALTER INDEX ${fill('x.')}`,
  ];

  it.each(statements.map((sql, i) => [i, sql]))('classifies adversarial statement %i (1 MB) in well under 50 ms', (_i, sql) => {
    const started = performance.now();
    isDeferredStatement(sql);
    schemaStatementTable(sql);
    foreignKeyTarget(sql);
    referencesAuthUsers(sql);
    filterSchemaObjects([sql], { includeIndexes: false, includeForeignKeys: false });
    filterSchemaStatements([sql], new Set(['t']));
    makeIdempotent(sql);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('still classifies statements far longer than the part it reads', () => {
    const columns = Array.from({ length: 1600 }, (_, i) => `    column_with_a_long_name_${i} text DEFAULT 'x'::text`).join(',\n');
    const table = `CREATE TABLE public.wide (\n${columns}\n);`;
    expect(table.length).toBeGreaterThan(64 * 1024);
    expect(schemaStatementTable(table)).toBe('wide');

    const key = `ALTER TABLE ONLY public.orders\n    ADD CONSTRAINT orders_user_fkey FOREIGN KEY (user_id) REFERENCES public.users(id)${' '.repeat(100_000)};`;
    expect(isDeferredStatement(key)).toBe(true);
    expect(foreignKeyTarget(key)).toBe('users');
    expect(filterSchemaObjects([key], { includeIndexes: true, includeForeignKeys: false })).toEqual({
      kept: [],
      skippedIndexes: 0,
      skippedForeignKeys: 1,
    });
  });

  it('resolves the referenced table as Postgres does', () => {
    expect(referencesAuthUsers('ALTER TABLE ONLY public.p ADD CONSTRAINT k FOREIGN KEY (u) REFERENCES AUTH.USERS(id);')).toBe(true);
    expect(referencesAuthUsers('ALTER TABLE ONLY public.p ADD CONSTRAINT k FOREIGN KEY (u) REFERENCES "auth"."Users"(id);')).toBe(false);
    expect(foreignKeyTarget('ALTER TABLE ONLY public.p ADD CONSTRAINT k FOREIGN KEY ("a", b) REFERENCES public."Order Items"(id, x);')).toBe('Order Items');
    expect(foreignKeyTarget('ALTER TABLE ONLY public.p ADD CONSTRAINT k FOREIGN KEY (a) REFERENCES other.t(id);')).toBeNull();
  });
});
