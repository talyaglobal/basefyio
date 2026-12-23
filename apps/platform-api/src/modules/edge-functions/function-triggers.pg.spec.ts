/**
 * Stage 16 against a real Postgres: the outbox installed in a project database by its own (non-superuser) role, rows
 * written by a low role that has no right on `bf_hooks`, the pump into `edge_function_events` (migrations applied),
 * duplicates absorbed, the delivery claim under two processes, lease expiry, and a writer never blocked by a poll.
 *
 * Runs only with FN_PG_TEST_URL set to a superuser URL of a throwaway server whose `postgres` database has the
 * platform migrations applied (see function-invocations.pg.spec.ts), e.g.
 *   docker run -d --rm -e POSTGRES_PASSWORD=pw -p 55439:5432 postgres:16
 *   DATABASE_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx prisma migrate deploy
 *   FN_PG_TEST_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx jest function-triggers.pg --runInBand
 */
import { randomBytes, randomUUID } from 'crypto';
import { Client, Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { FunctionEventsService } from './function-events.service';
import { installDbTrigger, removeDbTrigger, setDbTriggersPaused } from './function-trigger-installer';

const URL_ = process.env.FN_PG_TEST_URL;
const d = URL_ ? describe : describe.skip;

d('Stage 16 outbox and delivery queue on Postgres', () => {
  jest.setTimeout(60_000);
  const tag = randomBytes(4).toString('hex');
  const db = `fntrg_${tag}`;
  const owner = `fntrg_owner_${tag}`;
  // Built at run time: a throwaway password for a throwaway role.
  const ownerPw = randomBytes(12).toString('hex');
  const projectId = `proj-${tag}`;
  const fnId = `fn-${tag}`;
  let admin: Client;
  let su: Client; // superuser inside the project database (plays the writers with SET ROLE)
  let ownerPool: Pool;
  let prisma: PrismaClient;
  const runner = { runAsOwner: async <T>(_p: string, fn: (c: any) => Promise<T>): Promise<T> => {
    const c = await ownerPool.connect();
    try {
      return await fn(c);
    } finally {
      c.release();
    }
  } };
  const trigger = { id: randomUUID(), schemaName: 'public', tableName: 'orders', events: ['insert', 'update', 'delete'] };
  const target = (database: string, user?: string, password?: string) => {
    const u = new URL(URL_!);
    return { host: u.hostname, port: Number(u.port || 5432), user: user ?? decodeURIComponent(u.username), password: password ?? decodeURIComponent(u.password), database };
  };
  const svc = (prismaClient: PrismaClient) =>
    new FunctionEventsService(
      prismaClient as any,
      { get: (k: string) => (k === 'edgeFunctions.triggersEnabled' ? true : undefined) } as any,
      { serverEnabled: () => true, platformOpen: async () => null } as any,
      { planForProject: async () => ({ freeTier: false }) } as any,
      { setAsyncSink: () => undefined, invokeEvent: jest.fn() } as any,
      runner as any,
    );

  beforeAll(async () => {
    admin = new Client(target('postgres'));
    await admin.connect();
    await admin.query(`CREATE ROLE ${owner} LOGIN PASSWORD '${ownerPw}'`);
    for (const r of ['anon', 'authenticated', 'service_role']) {
      await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN CREATE ROLE ${r} NOLOGIN; END IF; END $$`);
    }
    await admin.query(`CREATE DATABASE ${db}`);
    await admin.query(`REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${db} TO ${owner}`);
    su = new Client(target(db));
    await su.connect();
    await su.query(`GRANT ALL ON SCHEMA public TO ${owner}`);
    ownerPool = new Pool({ ...target(db, owner, ownerPw), max: 3 });
    await ownerPool.query(`CREATE TABLE public.orders (id bigserial PRIMARY KEY, note text)`);
    await ownerPool.query(`CREATE TABLE public.untouched (id int PRIMARY KEY)`);
    await ownerPool.query(`GRANT USAGE ON SCHEMA public TO anon, authenticated`);
    await ownerPool.query(`GRANT INSERT, UPDATE, DELETE, SELECT ON public.orders, public.untouched TO anon, authenticated`);
    await ownerPool.query(`GRANT USAGE ON SEQUENCE public.orders_id_seq TO anon, authenticated`);
    prisma = new PrismaClient({ datasources: { db: { url: URL_ } } });
    await prisma.edgeFunctionTrigger.create({
      data: { id: trigger.id, projectId, functionId: fnId, source: 'database', events: trigger.events, schemaName: 'public', tableName: 'orders', keyColumns: ['id'], state: 'active', maxAttempts: 3 },
    });
  });

  afterAll(async () => {
    await prisma?.edgeFunctionEvent.deleteMany({ where: { projectId } }).catch(() => undefined);
    await prisma?.edgeFunctionTrigger.deleteMany({ where: { projectId } }).catch(() => undefined);
    await prisma?.$disconnect();
    await ownerPool?.end();
    await su?.end();
    // The throwaway database and role stay on the throwaway server (removed with its container).
    await admin?.end();
  });

  it('the project role installs the outbox; the trigger function is SECURITY DEFINER with a fixed search_path and no PUBLIC execute', async () => {
    await installDbTrigger(runner as any, projectId, trigger, ['id'], false);
    await installDbTrigger(runner as any, projectId, trigger, ['id'], false); // idempotent
    const fn = await su.query(`SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec FROM pg_proc p WHERE p.oid = 'bf_hooks.capture()'::regprocedure`);
    expect(fn.rows[0]).toMatchObject({ prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'], owner, anon_exec: false });
    const trg = await su.query(`SELECT tgname, tgrelid::regclass::text AS rel FROM pg_trigger WHERE tgfoid = 'bf_hooks.capture()'::regprocedure`);
    expect(trg.rows).toEqual([{ tgname: `bf_hook_${trigger.id.replace(/-/g, '')}`, rel: 'orders' }]);
  });

  it('a writer without any right on bf_hooks still writes, the row lands in the outbox, and it cannot read the outbox', async () => {
    await su.query('BEGIN');
    await su.query('SET LOCAL ROLE anon');
    await su.query(`INSERT INTO public.orders (note) VALUES ('a'), ('b')`);
    await su.query(`UPDATE public.orders SET note = 'c' WHERE note = 'a'`);
    await su.query(`INSERT INTO public.untouched VALUES (1)`);
    await expect(su.query('SELECT * FROM bf_hooks.outbox')).rejects.toThrow(/permission denied/);
    await su.query('ROLLBACK');
    await su.query('BEGIN');
    await su.query('SET LOCAL ROLE authenticated');
    await su.query(`INSERT INTO public.orders (note) VALUES ('x')`);
    // Nor can it attach the trigger function to a table of its own.
    await su.query('CREATE TEMP TABLE mine (id int)');
    await expect(su.query(`CREATE TRIGGER t AFTER INSERT ON mine FOR EACH ROW EXECUTE FUNCTION bf_hooks.capture('${trigger.id}')`)).rejects.toThrow(/permission denied/);
    await su.query('ROLLBACK');
    await su.query(`INSERT INTO public.orders (note) VALUES ('kept')`);
    const rows = await su.query(`SELECT op, row_key FROM bf_hooks.outbox WHERE trigger_id = $1 ORDER BY created_at`, [trigger.id]);
    // Rolled-back writes leave nothing; the untouched table has no trigger.
    expect(rows.rows).toEqual([{ op: 'insert', row_key: { id: expect.any(Number) } }]);
  });

  it('the pump copies each outbox row once (key = outbox row id) and empties the outbox; a second poll adds nothing', async () => {
    const events = svc(prisma);
    await ownerPool.query(`DELETE FROM public.orders`);
    await su.query(`INSERT INTO public.orders (note) SELECT 'n' || g FROM generate_series(1, 5) g`);
    const trig = (await events.dbTriggers(Date.now() + 60_000)).get(projectId)!;
    expect(trig).toHaveLength(1);
    const moved = await events.pumpProject(projectId, trig);
    expect(moved).toBeGreaterThanOrEqual(5);
    expect((await su.query('SELECT count(*)::int AS n FROM bf_hooks.outbox')).rows[0].n).toBe(0);
    const before = await prisma.edgeFunctionEvent.count({ where: { projectId } });
    expect(await events.pumpProject(projectId, trig)).toBe(0);
    expect(await prisma.edgeFunctionEvent.count({ where: { projectId } })).toBe(before);
    const one = await prisma.edgeFunctionEvent.findFirst({ where: { projectId, eventType: 'db.delete' } });
    expect(one?.payload).toMatchObject({ data: { schema: 'public', table: 'orders', op: 'delete', key: { id: expect.any(Number) } } });
  });

  it('a copy that reached the platform but whose outbox delete was lost is not delivered twice', async () => {
    const events = svc(prisma);
    await su.query(`INSERT INTO public.orders (note) VALUES ('dup')`);
    const { rows } = await su.query(`SELECT id::text AS id, created_at FROM bf_hooks.outbox`);
    expect(rows).toHaveLength(1);
    // The first pump's copy committed on the platform, then the process died before the project transaction committed.
    await prisma.edgeFunctionEvent.create({ data: { projectId, functionId: fnId, triggerId: trigger.id, eventType: 'db.insert', dedupeKey: `db:${rows[0].id}`, payload: {} } });
    const n0 = await prisma.edgeFunctionEvent.count({ where: { projectId, dedupeKey: `db:${rows[0].id}` } });
    await events.pumpProject(projectId, (await events.dbTriggers(Date.now() + 120_000)).get(projectId)!);
    expect(await prisma.edgeFunctionEvent.count({ where: { projectId, dedupeKey: `db:${rows[0].id}` } })).toBe(n0);
    expect((await su.query('SELECT count(*)::int AS n FROM bf_hooks.outbox')).rows[0].n).toBe(0);
  });

  it('a poll holding outbox rows never blocks a writer', async () => {
    await su.query(`INSERT INTO public.orders (note) VALUES ('held')`);
    const holder = await ownerPool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM bf_hooks.outbox FOR UPDATE SKIP LOCKED`);
      const t0 = Date.now();
      await su.query(`SET lock_timeout = '1s'`);
      await su.query(`INSERT INTO public.orders (note) VALUES ('while held')`);
      await su.query(`UPDATE public.orders SET note = 'held2' WHERE note = 'held'`);
      expect(Date.now() - t0).toBeLessThan(1000);
      // A second poll skips the held rows and takes only the new ones.
      const other = await ownerPool.connect();
      try {
        await other.query('BEGIN');
        const r = await other.query(`SELECT id FROM bf_hooks.outbox ORDER BY created_at FOR UPDATE SKIP LOCKED`);
        expect(r.rows.length).toBe(2);
        await other.query('ROLLBACK');
      } finally {
        other.release();
      }
      await holder.query('ROLLBACK');
    } finally {
      holder.release();
    }
  });

  it('a paused trigger writes nothing (no DDL); resumed, it writes again', async () => {
    await ownerPool.query('DELETE FROM bf_hooks.outbox');
    await setDbTriggersPaused(runner as any, projectId, [trigger.id], true);
    await su.query(`INSERT INTO public.orders (note) VALUES ('paused')`);
    expect((await su.query('SELECT count(*)::int AS n FROM bf_hooks.outbox')).rows[0].n).toBe(0);
    await setDbTriggersPaused(runner as any, projectId, [trigger.id], false);
    await su.query(`INSERT INTO public.orders (note) VALUES ('resumed')`);
    expect((await su.query('SELECT count(*)::int AS n FROM bf_hooks.outbox')).rows[0].n).toBe(1);
  });

  it('two processes claim disjoint events; a lease that ran out is claimed again; a late result of the old owner is dropped', async () => {
    await prisma.edgeFunctionEvent.deleteMany({ where: { projectId } });
    const ids: string[] = Array.from({ length: 6 }, () => randomUUID());
    // Distinct due times, so which events are the oldest does not depend on how fast the inserts ran.
    const due = Date.now() - 60_000;
    for (const [i, id] of ids.entries()) await prisma.edgeFunctionEvent.create({ data: { id, projectId, functionId: fnId, eventType: 'auth.user.created', payload: { data: {} }, nextAttemptAt: new Date(due + i) } });
    const a = svc(prisma);
    const b = svc(prisma);
    const now = new Date();
    // Per project at most DELIVERY_PER_PROJECT_INFLIGHT (2) per claim.
    const [ca, cb] = await Promise.all([a.claim(10, [], now), b.claim(10, [], now)]);
    const mine = (x: { id: string }[]) => x.map((e) => e.id).filter((id) => ids.includes(id));
    const got = [...mine(ca), ...mine(cb)];
    expect(new Set(got).size).toBe(got.length);
    expect(mine(ca).length).toBeLessThanOrEqual(2);
    // Follow the oldest event: after a lease runs out it is first in line again. Either process may have claimed it.
    const [owner, other, claimed] = mine(ca).includes(ids[0]) ? [a, b, ca] : [b, a, cb];
    const first = claimed.find((e) => e.id === ids[0])!;
    expect(first.attempts).toBe(1);
    // The lease runs out (process died): another process claims it again, attempt 2.
    // A claim takes 2 per project, so the waiting events may come first: claim until it is its turn.
    let again: Awaited<ReturnType<typeof other.claim>>[number] | undefined;
    for (let round = 1; round <= 6 && !again; round++) {
      again = (await other.claim(10, [], new Date(now.getTime() + round * 200_000))).find((e) => e.id === first.id);
    }
    expect(again?.attempts).toBe(2);
    // The first owner's late result is not written.
    await owner.settle(first, { outcome: 'delivered', httpStatus: 200 });
    expect((await prisma.edgeFunctionEvent.findUnique({ where: { id: first.id } }))?.status).toBe('running');
    await other.settle(again!, { outcome: 'delivered', httpStatus: 200 });
    expect((await prisma.edgeFunctionEvent.findUnique({ where: { id: first.id } }))?.status).toBe('delivered');
  });

  it('a project that is already at its per-project cap on this process is left out of the claim', async () => {
    await prisma.edgeFunctionEvent.deleteMany({ where: { projectId } });
    await prisma.edgeFunctionEvent.create({ data: { projectId, functionId: fnId, eventType: 'auth.user.created', payload: {}, nextAttemptAt: new Date(Date.now() - 1000) } });
    const a = svc(prisma);
    expect((await a.claim(10, [projectId], new Date())).filter((e) => e.projectId === projectId)).toHaveLength(0);
    expect((await a.claim(10, [], new Date())).filter((e) => e.projectId === projectId)).toHaveLength(1);
  });

  it('removing the last trigger removes the outbox schema; other tables were never touched', async () => {
    await removeDbTrigger(runner as any, projectId, trigger);
    expect((await su.query(`SELECT to_regnamespace('bf_hooks') AS s`)).rows[0].s).toBeNull();
    expect((await su.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE NOT tgisinternal`)).rows[0].n).toBe(0);
    await su.query(`INSERT INTO public.orders (note) VALUES ('after removal')`);
  });
});
