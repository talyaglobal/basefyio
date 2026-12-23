/**
 * Realtime delivery for tables whose primary key holds a time, on a real Postgres
 * (MIGRATION_PG_TEST_URL; skipped without it). An event carries a time to the millisecond, the column
 * keeps microseconds, and the two print differently: such tables received no INSERT or UPDATE at all.
 * The test works in a database of its own, which goes away with the throwaway server.
 */
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import { RealtimePolicyService } from './realtime-policy.service';
import type { DataChangeEvent, PolicySubscriber } from './realtime-data.types';

const url = process.env.MIGRATION_PG_TEST_URL;
const describePg = url ? describe : describe.skip;

describePg('realtime policies and keys that hold a time (Postgres)', () => {
  const db = `rt_policy_${randomBytes(4).toString('hex')}`;
  let c: Client;
  let svc: RealtimePolicyService;

  const sub = (id: string) => ({ role: 'authenticated', policyGroup: id, jwtClaims: { sub: id } }) as unknown as PolicySubscriber;
  const alice = sub('alice');
  const bob = sub('bob');

  const deliveredTo = async (entity: string, row: Record<string, unknown>) => {
    const event = { type: 'INSERT', kind: 'table', entity, new: row, old: null } as unknown as DataChangeEvent;
    const { deliverTo } = await svc.filterByPolicy('p1', event, [alice, bob]);
    return deliverTo.map((s) => s.policyGroup);
  };
  const overJson = (row: Record<string, unknown>) => JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
  const insert = async (sql: string) => (await c.query(`${sql} RETURNING *`)).rows[0] as Record<string, unknown>;

  beforeAll(async () => {
    const admin = new Client({ connectionString: url });
    await admin.connect();
    // Another spec may create the role at the same moment; either way it exists afterwards.
    await admin.query('CREATE ROLE authenticated NOLOGIN').catch(() => undefined);
    await admin.query(`CREATE DATABASE ${db}`);
    await admin.end();
    const at = new URL(url!);
    at.pathname = `/${db}`;
    c = new Client({ connectionString: at.toString() });
    await c.connect();
    const ownRows = (table: string) => `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own ON ${table} USING (owner = current_setting('request.jwt.claims', true)::json->>'sub');
      GRANT SELECT ON ${table} TO authenticated`;
    for (const [table, type] of [['readings', 'timestamptz'], ['local_readings', 'timestamp'], ['days', 'date']]) {
      await c.query(`CREATE TABLE ${table} (owner text, at ${type}, note int, PRIMARY KEY (at, owner)); ${ownRows(table)}`);
    }
    // The time alone is the key: two owners can share a millisecond.
    await c.query(`CREATE TABLE ticks (at timestamptz PRIMARY KEY, owner text); ${ownRows('ticks')}`);
    const project = {
      dbHost: at.hostname,
      dbPort: Number(at.port || 5432),
      dbUser: decodeURIComponent(at.username),
      dbPassword: decodeURIComponent(at.password),
      dbName: db,
    };
    svc = new RealtimePolicyService({ project: { findFirst: async () => project } } as any, { get: () => undefined } as any);
  });

  afterAll(async () => {
    svc?.onModuleDestroy();
    await c?.end();
  });

  it.each([
    ['readings', `'2026-01-02 03:04:05.123456+00'`],
    ['readings', `'2026-01-02 03:04:06+00'`],
    ['local_readings', `'2026-01-02 03:04:05.123456'`],
    ['days', `'2026-01-02'`],
  ])('%s keyed by %s reaches the owner and nobody else', async (table, at) => {
    const row = await insert(`INSERT INTO ${table} VALUES ('alice', ${at}, 1)`);
    expect(row.at).toBeInstanceOf(Date);
    expect(await deliveredTo(table, row)).toEqual(['alice']);
  });

  it('an event that travelled between instances as JSON', async () => {
    const row = await insert(`INSERT INTO readings VALUES ('bob', '2026-02-02 03:04:05.654321+00', 1)`);
    expect(await deliveredTo('readings', overJson(row))).toEqual(['bob']);
  });

  it('a time kept as text in another format than the server prints', async () => {
    await insert(`INSERT INTO readings VALUES ('bob', '2026-03-02 03:04:05.654321+00', 1)`);
    expect(await deliveredTo('readings', { owner: 'bob', at: '2026-03-02T03:04:05.654321+00:00', note: 1 })).toEqual(['bob']);
  });

  it('a row that shares its millisecond with a row the user may not read is withheld', async () => {
    const mine = await insert(`INSERT INTO ticks VALUES ('2026-01-02 03:04:05.123100+00', 'alice')`);
    expect(await deliveredTo('ticks', mine)).toEqual(['alice']);
    const other = await insert(`INSERT INTO ticks VALUES ('2026-01-02 03:04:05.123900+00', 'bob')`);
    expect(await deliveredTo('ticks', other)).toEqual([]);
  });
});
