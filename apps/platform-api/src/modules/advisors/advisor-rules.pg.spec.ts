/** The rules against a real catalog. Skipped unless MIGRATION_PG_TEST_URL is set; it makes and drops its own schemas. */
import { Pool, PoolClient } from 'pg';
import { ADVISOR_RULES } from './advisor-rules';
import { runRules } from './advisors.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const S = `Adv ${process.pid}`;

(url ? describe : describe.skip)('advisor rules on PostgreSQL', () => {
  let pool: Pool;
  let c: PoolClient;
  const made: string[] = [];
  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 2 });
    c = await pool.connect();
    for (const role of ['anon', 'authenticated']) {
      const { rowCount } = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (rowCount) continue;
      await c.query(`CREATE ROLE ${role}`);
      made.push(role);
    }
    await c.query(`CREATE SCHEMA "${S}"; SET search_path = "${S}";
      GRANT USAGE ON SCHEMA "${S}" TO anon, authenticated;
      CREATE TABLE orders (id bigint PRIMARY KEY, owner text, total int, note text);
      ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own ON orders FOR SELECT USING (owner = current_user);
      CREATE TABLE open_facts (id bigint PRIMARY KEY, v int);
      CREATE TABLE forgotten (id bigint PRIMARY KEY, owner text);
      CREATE POLICY own ON forgotten FOR SELECT USING (owner = current_user);
      CREATE POLICY own_write ON forgotten FOR INSERT WITH CHECK (owner = current_user);

      CREATE MATERIALIZED VIEW direct_mv AS SELECT owner, total FROM orders;
      CREATE VIEW step AS SELECT owner, total FROM orders;
      CREATE MATERIALIZED VIEW "Through View" AS SELECT * FROM step;
      CREATE MATERIALIZED VIEW closed_mv AS SELECT * FROM orders;
      CREATE MATERIALIZED VIEW facts_mv AS SELECT * FROM open_facts;
      GRANT SELECT ON direct_mv, facts_mv TO anon, authenticated;
      GRANT SELECT ON "Through View" TO authenticated;

      CREATE INDEX total_a ON orders (total);
      CREATE INDEX "total B" ON orders (total);
      CREATE INDEX total_desc ON orders (total DESC);
      CREATE INDEX total_part ON orders (total) WHERE total > 0;
      CREATE INDEX total_hash ON orders USING hash (total);
      CREATE INDEX total_note ON orders (total, note);
      CREATE INDEX total_incl ON orders (total) INCLUDE (note);
      CREATE INDEX id_again ON orders (id);
      CREATE INDEX lower_a ON orders (lower(note));
      CREATE INDEX lower_b ON orders (lower(note));
      CREATE INDEX upper_a ON orders (upper(note));
      CREATE UNIQUE INDEX fact_v ON open_facts (v);
      CREATE UNIQUE INDEX fact_v2 ON open_facts (v);
      CREATE UNIQUE INDEX fact_v_nulls ON open_facts (v) NULLS NOT DISTINCT;`);
  });
  afterAll(async () => {
    if (!c) return;
    await c.query(`DROP SCHEMA "${S}" CASCADE`);
    for (const role of made) await c.query(`DROP ROLE ${role}`).catch(() => undefined);
    c.release();
    await pool.end();
  });

  const found = async (ruleId: string) => {
    const report = await runRules(c, ADVISOR_RULES);
    expect(report.skippedRules).toEqual([]);
    return report.findings.filter((f) => f.ruleId === ruleId && f.entity.startsWith(`${S}.`));
  };

  it('finds materialized views that show rows of protected tables, also through a view', async () => {
    const f = await found('materialized_view_exposed');
    expect(f.map((x) => [x.entity, x.severity])).toEqual([
      [`${S}.direct_mv`, 'error'],
      [`${S}.Through View`, 'warn'],
    ]);
    for (const x of f) await c.query(x.fixSql);
    expect(await found('materialized_view_exposed')).toEqual([]);
  });

  it('says when a table has policies that are not applied', async () => {
    const byTable = new Map((await found('rls_disabled')).map((x) => [x.entity, x]));
    expect(byTable.get(`${S}.forgotten`)?.detail).toMatch(/has 2 policies, but they are not applied/);
    expect(byTable.get(`${S}.open_facts`)?.detail).not.toMatch(/polic(y|ies), but/);
    await c.query(byTable.get(`${S}.forgotten`)!.fixSql);
    expect((await found('rls_disabled')).map((x) => x.entity)).toEqual([`${S}.open_facts`]);
  });

  it('finds only indexes that do the same work, and its fix leaves one of each', async () => {
    const f = await found('duplicate_index');
    expect(f.map((x) => x.entity).sort()).toEqual([`${S}.fact_v2`, `${S}.id_again`, `${S}.lower_b`, `${S}.total B`].sort());
    expect(f.find((x) => x.entity.endsWith('id_again'))?.detail).toMatch(/orders_pkey/);
    for (const x of f) await c.query(x.fixSql);
    expect(await found('duplicate_index')).toEqual([]);
  });
});
