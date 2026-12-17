/**
 * The outbox pump against rows a project owner wrote by hand (security review, 2026-12-17): `bf_hooks.outbox` belongs to
 * the project's own role, so it may hold anything. The claim must bound every column inside the project database
 * (nothing large reaches the API), delete oversized and malformed rows without copying them, and never let one row
 * hold back the queue.
 *
 * Runs only with FN_PG_TEST_URL set (same throwaway server as function-triggers.pg.spec.ts), e.g.
 *   docker run -d --rm -e POSTGRES_PASSWORD=pw -p 55439:5432 postgres:16
 *   DATABASE_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx prisma migrate deploy
 *   FN_PG_TEST_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx jest function-outbox-bounds.pg --runInBand
 */
import { randomBytes, randomUUID } from 'crypto';
import { Client, Pool } from 'pg';
import { PrismaClient } from '@prisma/client';
import { EVENT_PAYLOAD_MAX_BYTES, FunctionEventsService } from './function-events.service';
import { installDbTrigger } from './function-trigger-installer';
import { CLAIM_OUTBOX_SQL, OUTBOX_ROW_KEY_MAX_BYTES } from './function-triggers.sql';

const URL_ = process.env.FN_PG_TEST_URL;
const d = URL_ ? describe : describe.skip;

d('Outbox rows written by hand are bounded and cannot block the pump', () => {
  jest.setTimeout(120_000);
  const tag = randomBytes(4).toString('hex');
  const db = `fnobx_${tag}`;
  const owner = `fnobx_owner_${tag}`;
  // Built at run time: a throwaway password for a throwaway role.
  const ownerPw = randomBytes(12).toString('hex');
  const projectId = `proj-${tag}`;
  const fnId = `fn-${tag}`;
  const trigger = { id: randomUUID(), schemaName: 'public', tableName: 'orders', events: ['insert', 'update', 'delete'] };
  let admin: Client;
  let ownerPool: Pool;
  let prisma: PrismaClient;
  const runner = {
    runAsOwner: async <T>(_p: string, fn: (c: any) => Promise<T>): Promise<T> => {
      const c = await ownerPool.connect();
      try {
        return await fn(c);
      } finally {
        c.release();
      }
    },
  };
  const target = (database: string, user?: string, password?: string) => {
    const u = new URL(URL_!);
    return { host: u.hostname, port: Number(u.port || 5432), user: user ?? decodeURIComponent(u.username), password: password ?? decodeURIComponent(u.password), database };
  };
  const svc = () =>
    new FunctionEventsService(
      prisma as any,
      { get: (k: string) => (k === 'edgeFunctions.triggersEnabled' ? true : undefined) } as any,
      { serverEnabled: () => true, platformOpen: async () => null } as any,
      { planForProject: async () => ({ freeTier: false }) } as any,
      { setAsyncSink: () => undefined, invokeEvent: jest.fn() } as any,
      runner as any,
    );
  const outboxCount = async () => (await ownerPool.query('SELECT count(*)::int AS n FROM bf_hooks.outbox')).rows[0].n as number;
  const insertRaw = (sql: string, params: unknown[] = []) => ownerPool.query(`INSERT INTO bf_hooks.outbox (trigger_id, op, schema_name, table_name, row_key, created_at) ${sql}`, params);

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
    const su = new Client(target(db));
    await su.connect();
    await su.query(`GRANT ALL ON SCHEMA public TO ${owner}`);
    await su.end();
    ownerPool = new Pool({ ...target(db, owner, ownerPw), max: 3 });
    await ownerPool.query(`CREATE TABLE public.orders (id bigserial PRIMARY KEY, note text)`);
    prisma = new PrismaClient({ datasources: { db: { url: URL_ } } });
    await prisma.edgeFunctionTrigger.create({
      data: { id: trigger.id, projectId, functionId: fnId, source: 'database', events: trigger.events, schemaName: 'public', tableName: 'orders', keyColumns: ['id'], state: 'active', maxAttempts: 3 },
    });
    await installDbTrigger(runner as any, projectId, trigger, ['id'], false);
  });

  afterAll(async () => {
    await prisma?.edgeFunctionEvent.deleteMany({ where: { projectId } }).catch(() => undefined);
    await prisma?.edgeFunctionTrigger.deleteMany({ where: { projectId } }).catch(() => undefined);
    await prisma?.$disconnect();
    await ownerPool?.end();
    // The throwaway database and role stay on the throwaway server (removed with its container).
    await admin?.end();
  });

  it('the claim returns bounded columns only, whatever the owner wrote (a 20 MB key, 1 MB identifiers)', async () => {
    await ownerPool.query('DELETE FROM bf_hooks.outbox');
    await insertRaw(`VALUES ($1, 'insert', 'public', 'orders', jsonb_build_object('id', repeat('k', 20 * 1024 * 1024)), clock_timestamp())`, [trigger.id]);
    await insertRaw(`VALUES (repeat('t', 1024 * 1024), repeat('o', 1024 * 1024), repeat('s', 1024 * 1024), repeat('n', 1024 * 1024), '{"id":1}', clock_timestamp())`);
    const c = await ownerPool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query(CLAIM_OUTBOX_SQL, [200, OUTBOX_ROW_KEY_MAX_BYTES]);
      await c.query('ROLLBACK');
      expect(rows).toHaveLength(2);
      const big = rows.find((r: any) => r.oversize);
      expect(big).toMatchObject({ row_key: null, oversize: true, trigger_id: trigger.id });
      const wide = rows.find((r: any) => !r.oversize);
      expect(wide.trigger_id).toHaveLength(64);
      expect(wide.op).toHaveLength(8);
      expect(wide.schema_name).toHaveLength(64);
      expect(wide.table_name).toHaveLength(64);
      expect(Buffer.byteLength(JSON.stringify(rows))).toBeLessThan(4096);
    } finally {
      c.release();
    }
    expect(await outboxCount()).toBe(2); // rolled back: nothing lost
  });

  it('the pump deletes oversized and malformed rows without copying them; real rows behind them are delivered in the same poll', async () => {
    await ownerPool.query('DELETE FROM bf_hooks.outbox');
    // Poison first in the queue order: older than every real row.
    await insertRaw(`VALUES ($1, 'insert', 'public', 'orders', jsonb_build_object('id', repeat('k', 20 * 1024 * 1024)), now() - interval '1 hour')`, [trigger.id]);
    await insertRaw(`VALUES ($1, 'insert', 'public', 'orders', '{"id":2}', '-infinity')`, [trigger.id]);
    await insertRaw(`VALUES ($1, 'insert', 'public', 'orders', jsonb_build_object('id', repeat('y', ${OUTBOX_ROW_KEY_MAX_BYTES - 100})), now() - interval '59 minutes')`, [trigger.id]);
    await insertRaw(`VALUES (repeat('t', 1024 * 1024), 'insert', 'public', 'orders', '{"id":3}', now() - interval '58 minutes')`);
    await ownerPool.query(`INSERT INTO public.orders (note) VALUES ('real-1'), ('real-2')`);
    const events = svc();
    const trig = (await events.dbTriggers(Date.now() + 60_000)).get(projectId)!;
    const moved = await events.pumpProject(projectId, trig);
    // The two real inserts, the near-cap key (under the cap) and the -infinity row (time replaced by now).
    expect(moved).toBe(4);
    expect(await outboxCount()).toBe(0);
    const stored = await prisma.edgeFunctionEvent.findMany({ where: { projectId } });
    expect(stored).toHaveLength(4);
    for (const e of stored) expect(Buffer.byteLength(JSON.stringify(e.payload))).toBeLessThanOrEqual(EVENT_PAYLOAD_MAX_BYTES);
    expect(stored.some((e: any) => JSON.stringify(e.payload).includes('kkkk'))).toBe(false);
  });

  it('an outbox of nothing but poisoned rows is emptied, and the next real row is not held back', async () => {
    await prisma.edgeFunctionEvent.deleteMany({ where: { projectId } });
    await ownerPool.query('DELETE FROM bf_hooks.outbox');
    await insertRaw(`SELECT $1, 'insert', 'public', 'orders', jsonb_build_object('id', repeat('k', 64 * 1024)), clock_timestamp() FROM generate_series(1, 250)`, [trigger.id]);
    const events = svc();
    const trig = (await events.dbTriggers(Date.now() + 120_000)).get(projectId)!;
    expect(await events.pumpProject(projectId, trig)).toBe(0);
    expect(await events.pumpProject(projectId, trig)).toBe(0);
    expect(await outboxCount()).toBe(0);
    await ownerPool.query(`INSERT INTO public.orders (note) VALUES ('after')`);
    expect(await events.pumpProject(projectId, trig)).toBe(1);
    expect(await prisma.edgeFunctionEvent.count({ where: { projectId } })).toBe(1);
  });
});
