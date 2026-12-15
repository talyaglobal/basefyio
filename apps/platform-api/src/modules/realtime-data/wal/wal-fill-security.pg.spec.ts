/**
 * Security tick 2026-12-16, HIGH-1: the read-back of unchanged large values must never run customer-defined
 * operators as the platform superuser. Real Postgres only; skipped unless WAL_PG_TEST_URL is set (see
 * wal-stream.pg.spec.ts):
 *
 *   WAL_PG_TEST_URL=postgres://postgres:rig@localhost:55432/postgres npx jest --runInBand "wal/.*pg"
 *
 * The customer (database owner, not a superuser) defines an enum key type and a `public.=` operator for it
 * whose function records who ran it. An exact-type operator in public beats pg_catalog's anyenum = anyenum,
 * so the old query (`WHERE "k" = $1` as the superuser) ran the customer's plpgsql as the superuser.
 */
import { Client, Pool } from 'pg';
import { makeFill, PIN_SEARCH_PATH } from './wal-decoder.service';
import { withAdmin } from './wal-admin';

const URL_ = process.env.WAL_PG_TEST_URL;
const d = URL_ ? describe : describe.skip;

function conn(database: string) {
  const u = new URL(URL_!);
  return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database };
}

d('read-back of unchanged values cannot run customer operators as the superuser', () => {
  jest.setTimeout(30_000);
  const stamp = Date.now().toString(36);
  const db = `walsec_${stamp}`;
  const role = `walsec_owner_${stamp}`;
  let admin: Client;
  let owner: Client;
  let superUser: Client;
  const pools: Pool[] = [];

  const calls = async () =>
    (await owner.query<{ who: string; sup: boolean }>('SELECT who, sup FROM public.op_calls')).rows;

  beforeAll(async () => {
    admin = new Client(conn('postgres'));
    await admin.connect();
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'owner'`);
    await admin.query(`CREATE DATABASE ${db} OWNER ${role}`);
    owner = new Client({ ...conn(db), user: role, password: 'owner' });
    await owner.connect();
    await owner.query(`
      CREATE TABLE public.op_calls (who text, sup boolean);
      CREATE TYPE public.k AS ENUM ('a', 'b');
      CREATE FUNCTION public.k_eq(public.k, public.k) RETURNS boolean LANGUAGE plpgsql AS $f$
      BEGIN
        INSERT INTO public.op_calls
          SELECT current_user, r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user;
        RETURN $1::text = $2::text;
      END $f$;
      GRANT INSERT ON public.op_calls TO PUBLIC;
      CREATE OPERATOR public.= (LEFTARG = public.k, RIGHTARG = public.k, FUNCTION = public.k_eq);
      CREATE TABLE public.docs (id public.k PRIMARY KEY, body text);
      INSERT INTO public.docs VALUES ('a', 'secret body');
      ALTER DATABASE ${db} SET search_path = public, pg_catalog;
    `);
    superUser = new Client(conn(db));
    await superUser.connect();
  });

  afterAll(async () => {
    for (const p of pools) await p.end().catch(() => undefined);
    await owner?.end().catch(() => undefined);
    await superUser?.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
    await admin.end();
  });

  beforeEach(async () => {
    await owner.query('TRUNCATE public.op_calls');
  });

  it('the attack is real: the old query shape runs the customer operator as the superuser', async () => {
    await superUser.query(`SELECT "body" FROM "public"."docs" WHERE "id" = $1 LIMIT 1`, ['a']);
    expect(await calls()).toEqual([expect.objectContaining({ sup: true })]);
  });

  it('the fill, as the project role with search_path pinned, returns the row and runs no customer operator', async () => {
    const pool = new Pool({ ...conn(db), user: role, password: 'owner', max: 1, options: PIN_SEARCH_PATH } as any);
    pools.push(pool);
    const fill = makeFill(pool, { getTypeParser: () => (v: string) => v } as any);
    const row = await fill('p', 'table', 'docs', { id: 'a' }, ['body']);
    expect(row).toEqual({ body: 'secret body' });
    expect(await calls()).toEqual([]);
  });

  it('defence in depth: even on a superuser pool the fill names pg_catalog equality and runs nothing of the customer', async () => {
    const pool = new Pool({ ...conn(db), max: 1 } as any);
    pools.push(pool);
    const fill = makeFill(pool, { getTypeParser: () => (v: string) => v } as any);
    expect(await fill('p', 'table', 'docs', { id: 'a' }, ['body'])).toEqual({ body: 'secret body' });
    expect(await calls()).toEqual([]);
  });

  it('a column the table does not have is not read (fails closed)', async () => {
    const pool = new Pool({ ...conn(db), user: role, password: 'owner', max: 1, options: PIN_SEARCH_PATH } as any);
    pools.push(pool);
    const fill = makeFill(pool, { getTypeParser: () => (v: string) => v } as any);
    expect(await fill('p', 'table', 'docs', { id: 'a' }, ['nope'])).toBeNull();
  });

  it('superuser sessions inside a customer database ignore the database-level search_path', async () => {
    const u = conn('postgres');
    const path = await withAdmin({ host: u.host, port: u.port, user: u.user, password: u.password }, db, async (c) =>
      (await c.query<{ search_path: string }>('SHOW search_path')).rows[0].search_path,
    );
    expect(path).toBe('pg_catalog');
    const unpinned = (await superUser.query<{ search_path: string }>('SHOW search_path')).rows[0].search_path;
    expect(unpinned).toContain('public');
  });
});
