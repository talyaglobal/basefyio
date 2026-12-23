/**
 * Creating a table or collection is all or nothing, against a real PostgreSQL. Runs only with
 * MIGRATION_PG_TEST_URL set to a throwaway server (the test lab sets it).
 */
import { collectionsOn, freshDatabase } from '../source-migration/targets/pg-test-db.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('creating tables on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;

  beforeAll(async () => {
    db = await freshDatabase(url!, 'collection_create_test');
  });
  afterAll(async () => {
    await db?.drop();
  });

  const rel = async (name: string) => (await db.pool.query('SELECT to_regclass($1)::text AS r', [name])).rows[0].r;

  /** Refuses CREATE POLICY, the last step of both paths. */
  async function refusingPolicies(fn: () => Promise<void>) {
    await db.pool.query(`
      CREATE FUNCTION public.no_policies() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE EVENT TRIGGER no_policies ON ddl_command_start WHEN TAG IN ('CREATE POLICY') EXECUTE FUNCTION public.no_policies()`);
    try {
      await fn();
    } finally {
      await db.pool.query('DROP EVENT TRIGGER no_policies; DROP FUNCTION public.no_policies()');
    }
  }

  it('leaves no table behind when a later step fails, and works afterwards', async () => {
    const svc = collectionsOn(db.url);
    const columns = [{ name: 'a', type: 'TEXT', nullable: true }];
    await refusingPolicies(async () => {
      await expect(svc.createRelationalTable('p1', 'half_made', columns)).rejects.toThrow('refused');
      await expect(svc.createCollection('p1', 'half_docs')).rejects.toThrow('refused');
    });
    expect(await rel('public.half_made')).toBeNull();
    expect(await rel('nosql.half_docs')).toBeNull();

    expect(await svc.createRelationalTable('p1', 'half_made', columns)).toEqual({ created: true });
    await svc.createCollection('p1', 'half_docs');
    const secured = await db.pool.query(`SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('half_made', 'half_docs') AND relrowsecurity`);
    expect(secured.rows[0].n).toBe(2);
  });
});
