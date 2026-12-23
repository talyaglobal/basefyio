/**
 * Primary keys and links chosen in the Sheet to App editor, against a real PostgreSQL (#111): save, approve,
 * generate, edit again, plan and apply. Runs only with MIGRATION_PG_TEST_URL set to a throwaway server, e.g.
 *   MIGRATION_PG_TEST_URL=postgresql://postgres@127.0.0.1:55441/postgres npx jest blueprint-keys.pg
 */
import { collectionsOn, freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';
import { MigrationService } from '../migrations/migration.service';
import { BlueprintService } from './blueprint.service';
import { DataModel } from './blueprint.types';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

const col = (name: string, type = 'text', originalName = name) => ({ name, originalName, type, nullable: true, sampleValues: [] });

d('Sheet to App keys and links on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  let bp: any;
  let blueprints: BlueprintService;
  let migrations: MigrationService;

  beforeAll(async () => {
    db = await freshDatabase(url!, 'blueprint_keys_test');
  });
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.pool.query('DROP TABLE IF EXISTS public.orders, public.customers CASCADE');
    bp = { id: 'b', teamId: 't', projectId: 'p1', name: 'App', status: 'DRAFT', dataModel: { tables: [] }, generatedDataModel: null };
    const runs = new Map<string, any>();
    const prisma = {
      teamMember: { findUnique: async () => ({ id: 'm' }) },
      blueprint: { findUnique: async () => bp, update: async ({ data }: any) => (bp = { ...bp, ...data }), updateMany: async ({ data }: any) => ((bp = { ...bp, ...data }), { count: 1 }) },
      migrationRun: {
        create: async ({ data }: any) => {
          const run = { id: `r${runs.size}`, ...JSON.parse(JSON.stringify(data)) };
          runs.set(run.id, run);
          return run;
        },
        findUnique: async ({ where }: any) => runs.get(where.id),
        update: async ({ where, data }: any) => Object.assign(runs.get(where.id), data),
        updateMany: async ({ where, data }: any) => {
          const run = runs.get(where.id);
          if (run?.status !== where.status || run.appliedAt) return { count: 0 };
          Object.assign(run, data);
          return { count: 1 };
        },
      },
    };
    const collections = collectionsOn(db.url);
    blueprints = new BlueprintService(prisma as never, collections);
    migrations = new MigrationService(prisma as never, blueprints, collections);
  });

  const model = (): DataModel =>
    ({
      tables: [
        { name: 'orders', label: 'orders', columns: [col('customer_code'), col('billing_code'), col('total', 'numeric')] },
        { name: 'customers', label: 'customers', columns: [col('code'), col('name')], primaryKey: 'code' },
      ],
      relations: [
        { fromTable: 'orders', fromColumn: 'customer_code', toTable: 'customers', toColumn: 'code' },
        { fromTable: 'orders', fromColumn: 'billing_code', toTable: 'customers', toColumn: 'code' },
      ],
    }) as never;
  const sheets = [
    { name: 'customers', headers: ['code', 'name'], rows: [['A', 'Acme'], ['B', 'Bolt']] },
    { name: 'orders', headers: ['customer_code', 'billing_code', 'total'], rows: [['A', 'B', '5'], ['B', 'B', '7']] },
  ];
  const save = async (edit: DataModel) => {
    await blueprints.update('b', { dataModel: JSON.parse(JSON.stringify(edit)) }, 'u');
    bp.status = 'APPROVED';
  };
  const migrate = async (edit: DataModel) => {
    await save(edit);
    const run = await migrations.plan('b', 'u');
    const applied = await migrations.apply(run.id, true, 'u');
    expect(applied.status).toBe('APPLIED');
    expect(((await migrations.plan('b', 'u')).plan as any).changes).toEqual([]);
    return (run.plan as any).changes.map((c: any) => c.kind).sort();
  };
  /** "orders f customer_code>customers.code" and "customers p code", as the database sees them. */
  const constraints = async () =>
    (
      await db.pool.query(`
        SELECT c.conrelid::regclass::text AS t, c.contype::text AS k, a.attname AS col,
               c.confrelid::regclass::text AS ft, fa.attname AS fcol
          FROM pg_constraint c
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          LEFT JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = c.confkey[1]
         WHERE c.connamespace = 'public'::regnamespace AND c.contype IN ('p', 'f') ORDER BY 1, 2, 3`)
    ).rows.map((r) => `${r.t} ${r.k} ${r.col}${r.fcol ? `>${r.ft}.${r.fcol}` : ''}`);
  const generate = async () => {
    await save(model());
    return blueprints.generate('b', 'p1', 'u', sheets);
  };

  it('generates the chosen key, both links to one column, and imports the rows', async () => {
    const res = await generate();
    expect(res).toMatchObject({ created: 2, rows: { customers: 2, orders: 2 }, pendingChanges: false });
    expect(res.notes.filter((n) => /not added|not imported/.test(n))).toEqual([]);
    expect(await constraints()).toEqual([
      'customers p code',
      'orders f billing_code>customers.code',
      'orders f customer_code>customers.code',
      'orders p id',
    ]);
    await expect(db.pool.query(`INSERT INTO orders (customer_code) VALUES ('nobody')`)).rejects.toThrow(/foreign key/);
    await expect(db.pool.query(`INSERT INTO customers (code) VALUES ('A')`)).rejects.toThrow(/duplicate key/);
  });

  it('moves the key back to the generated id and forth again while rows and links stay', async () => {
    await generate();
    const generatedKey = model();
    delete generatedKey.tables[1].primaryKey;
    expect(await migrate(generatedKey)).toEqual(['change_primary_key']);
    expect(await constraints()).toEqual([
      'customers p id',
      'orders f billing_code>customers.code',
      'orders f customer_code>customers.code',
      'orders p id',
    ]);
    expect(await migrate(model())).toEqual(['change_primary_key']);
    expect(await constraints()).toContain('customers p code');
    expect((await db.pool.query('SELECT count(*)::int AS n FROM orders JOIN customers ON code = customer_code')).rows[0].n).toBe(2);
  });

  it('adds and removes columns and links, and links to the generated id', async () => {
    await generate();
    const edit = model();
    edit.tables[1].columns.push(col('parent_order', 'uuid') as never);
    edit.tables[0].columns.splice(1, 1);
    edit.relations = [
      edit.relations![0],
      { fromTable: 'customers', fromColumn: 'parent_order', toTable: 'orders', toColumn: 'id' },
    ];
    expect(await migrate(edit)).toEqual(['add_column', 'add_foreign_key', 'drop_column', 'drop_foreign_key']);
    expect(await constraints()).toEqual([
      'customers f parent_order>orders.id',
      'customers p code',
      'orders f customer_code>customers.code',
      'orders p id',
    ]);
  });

  it('changes the type of a linked key together with the columns that point at it', async () => {
    const numbers = [
      { ...sheets[0], rows: [['1', 'Acme'], ['2', 'Bolt']] },
      { ...sheets[1], rows: [['1', '2', '5']] },
    ];
    await save(model());
    await blueprints.generate('b', 'p1', 'u', numbers);
    const edit = model();
    edit.tables[1].columns[0].type = 'integer';
    edit.tables[0].columns[0].type = 'integer';
    edit.tables[0].columns[1].type = 'bigint';
    await migrate(edit);
    expect(await constraints()).toHaveLength(4);
  });

  it('lets the table use its own id column as the key', async () => {
    const own = model();
    own.tables[1].columns[0] = col('id', 'text', 'code') as never;
    own.tables[1].primaryKey = 'id';
    own.relations = own.relations!.map((r) => ({ ...r, toColumn: 'id' }));
    await save(own);
    const res = await blueprints.generate('b', 'p1', 'u', sheets);
    expect(res.rows).toEqual({ customers: 2, orders: 2 });
    expect(await constraints()).toContain('orders f customer_code>customers.id');
  });

  it('rolls the whole migration back when the rows do not fit a new link', async () => {
    const loose = model();
    loose.relations = [];
    await save(loose);
    await blueprints.generate('b', 'p1', 'u', sheets);
    await db.pool.query(`INSERT INTO orders (customer_code) VALUES ('nobody')`);
    await save(model());
    const run = await migrations.plan('b', 'u');
    await expect(migrations.apply(run.id, false, 'u')).rejects.toThrow(/violates foreign key/);
    expect(await constraints()).toEqual(['customers p code', 'orders p id']);
  });
});
