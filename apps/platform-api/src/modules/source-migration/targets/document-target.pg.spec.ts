/**
 * DocumentTarget against a real PostgreSQL. Runs only with MIGRATION_PG_TEST_URL set to a throwaway database the
 * test may create roles and schemas in, e.g.
 *   MIGRATION_PG_TEST_URL=postgresql://postgres@127.0.0.1:55441/postgres npx jest document-target.pg
 * Skipped otherwise (CI's unit job has no Postgres).
 */
import { DocumentTarget } from './document-target';
import { collectionsOn, freshDatabase } from './pg-test-db.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('DocumentTarget on PostgreSQL', () => {
  let db: Awaited<ReturnType<typeof freshDatabase>>;
  beforeAll(async () => {
    db = await freshDatabase(url!, 'mig_doc_target_test');
  });
  afterAll(async () => {
    await db?.drop();
  });

  it('creates the collection, upserts by id, skips what breaks the limits, and the SDK query reads it back', async () => {
    const t = new DocumentTarget(db.pool);
    expect(await t.ensureCollection('users')).toEqual({ created: true });
    expect(await t.ensureCollection('users')).toEqual({ created: false });

    const a = '00000000-0000-4000-8000-000000000001';
    const b = '00000000-0000-4000-8000-000000000002';
    const c = '00000000-0000-4000-8000-000000000003';
    const first = await t.insertMany('users', [
      { id: a, sourceId: 'u1', data: { name: 'Batuhan', company: 'technoplatz', _firestoreId: 'u1' }, createdAt: '2024-01-01T00:00:00Z' },
      { id: b, sourceId: 'u2', data: { name: 'Ada', company: 'technoplatz', _firestoreId: 'u2' } },
      { id: c, sourceId: 'u3', data: { blob: 'x'.repeat(1024 * 1024 + 10), _firestoreId: 'u3' } },
    ]);
    expect(first.written).toBe(2);
    expect(first.skipped.map((s) => s.sourceId)).toEqual(['u3']);

    // A re-run updates in place.
    await t.insertMany('users', [{ id: a, sourceId: 'u1', data: { name: 'Batuhan', company: 'technoplatz', city: 'Istanbul', _firestoreId: 'u1' } }]);
    expect(await t.countWith('users', '_firestoreId')).toBe(2);

    const svc = collectionsOn(db.url);
    const one = await svc.findDocuments('p1', 'users', { filter: { name: 'Batuhan' }, limit: 1 });
    expect(one.data).toHaveLength(1);
    expect(one.data[0].data).toMatchObject({ name: 'Batuhan', city: 'Istanbul', _firestoreId: 'u1' });
    expect(new Date(one.data[0].created_at).toISOString()).toBe('2024-01-01T00:00:00.000Z');
    const many = await svc.findDocuments('p1', 'users', { filter: { company: 'technoplatz' } });
    expect(many.total).toBe(2);

    // RLS stays on and only service_role has a policy, as for a collection made in the dashboard.
    const rls = await db.pool.query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'nosql.users'::regclass`);
    expect(rls.rows[0].relrowsecurity).toBe(true);
    const pol = await db.pool.query(`SELECT polname FROM pg_policy WHERE polrelid = 'nosql.users'::regclass`);
    expect(pol.rows.map((r) => r.polname)).toEqual(['service_role_all']);
  });

  it('an index build that passes its statement timeout is stopped and answered as timed out', async () => {
    const t = new DocumentTarget(db.pool);
    await t.ensureCollection('locked');
    // Another session holds the table: the build waits for the lock until its own timeout ends it.
    const holder = await db.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE nosql.locked IN ACCESS EXCLUSIVE MODE');
      const made = await t.ensureIndex('locked', ['company'], { timeoutMs: 300 });
      expect(made).toEqual({ ok: false, reason: 'timeout', name: 'idx_locked_company' });
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
    expect((await t.ensureIndex('locked', ['company'], { timeoutMs: 5000 })).ok).toBe(true);
  });

  it('long collection names get distinct field indexes, and an index name held by another table is not reported as made', async () => {
    const t = new DocumentTarget(db.pool);
    const a = 'k'.repeat(58) + '_one';
    const b = 'k'.repeat(58) + '_two';
    await t.ensureCollection(a);
    await t.ensureCollection(b);
    const ia = await t.ensureIndex(a, ['company']);
    const ib = await t.ensureIndex(b, ['company']);
    expect(ia.ok && ib.ok).toBe(true);
    const rows = await db.pool.query(`SELECT tablename FROM pg_indexes WHERE schemaname = 'nosql' AND indexname = ANY($1) ORDER BY tablename`, [
      [(ia as { name: string }).name, (ib as { name: string }).name],
    ]);
    expect(rows.rows.map((r) => r.tablename)).toEqual([a, b]);

    // The name this collection's index would get, already taken by an index of another collection.
    await t.ensureCollection('taken');
    await t.ensureCollection('other');
    await db.pool.query(`CREATE INDEX "idx_taken_company" ON nosql.other ((data->>'company'))`);
    expect(await t.ensureIndex('taken', ['company'])).toEqual({ ok: false, reason: 'missing', name: 'idx_taken_company' });
  });

  it('reports NUL characters instead of failing the batch', async () => {
    const t = new DocumentTarget(db.pool);
    await t.ensureCollection('notes');
    const res = await t.insertMany('notes', [
      { id: '00000000-0000-4000-8000-000000000011', sourceId: 'n1', data: { s: 'ok' } },
      { id: '00000000-0000-4000-8000-000000000012', sourceId: 'n2', data: { s: 'a\u0000b' } },
    ]);
    expect(res.written).toBe(1);
    expect(res.skipped.map((s) => [s.sourceId, s.why])).toEqual([['n2', 'nul']]);
  });

  it('stores the text "\\u0000" (not a NUL character) as it is', async () => {
    const t = new DocumentTarget(db.pool);
    await t.ensureCollection('texts');
    const res = await t.insertMany('texts', [{ id: '00000000-0000-4000-8000-000000000021', sourceId: 't1', data: { s: 'a\\u0000b' } }]);
    expect(res).toEqual({ written: 1, skipped: [] });
    const back = await db.pool.query(`SELECT data->>'s' AS s FROM nosql.texts`);
    expect(back.rows[0].s).toBe('a\\u0000b');
  });

  it('creates two collections with long names that share a prefix (distinct index names)', async () => {
    const t = new DocumentTarget(db.pool);
    const a = 'c'.repeat(52) + '_alpha';
    const b = 'c'.repeat(52) + '_bravo';
    expect(await t.ensureCollection(a)).toEqual({ created: true });
    expect(await t.ensureCollection(b)).toEqual({ created: true });
    const idx = await db.pool.query(`SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = 'nosql' AND indexname LIKE 'idx_ccc%'`);
    expect(idx.rows[0].n).toBe(2);
  });
});
