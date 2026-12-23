jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
// `drop database … with (force)` can still meet a connection that is closing; the API runs with this guard too.
import '../../common/pg/install-pg-idle-error-guard';
import { SupabaseImportService } from './supabase-import.service';

/** A repeat import ("sync") against two real databases: the source has gained rows, the destination must get exactly those. */
const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('sync of one table (real PostgreSQL)', () => {
  const names = { src: `sync_src_${process.pid}`, dst: `sync_dst_${process.pid}` };
  let admin: Pool;
  let src: Pool;
  let dst: Pool;
  let svc: any;
  const at = (db: string) => {
    const u = new URL(url!);
    u.pathname = `/${db}`;
    return new Pool({ connectionString: u.toString(), max: 3 });
  };
  const both = async (sql: string) => {
    await src.query(sql);
    await dst.query(sql);
  };
  const dump = async (p: Pool, table: string) => (await p.query(`select t::text as r from ${table} t order by 1`)).rows.map((r) => r.r);

  beforeAll(async () => {
    for (const level of ['log', 'warn', 'debug'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    admin = new Pool({ connectionString: url, max: 1 });
    for (const db of Object.values(names)) await admin.query(`create database ${db}`);
    src = at(names.src);
    dst = at(names.dst);
    svc = new SupabaseImportService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  });
  afterAll(async () => {
    await src?.end();
    await dst?.end();
    for (const db of Object.values(names)) await admin?.query(`drop database if exists ${db} with (force)`);
    await admin?.end();
  });

  it('copies every value exactly: json, arrays, microseconds, generated and identity columns', async () => {
    await both(`create table exact (
      id bigint generated always as identity primary key, tags jsonb, note jsonb, names text[], big jsonb,
      at timestamptz, day date, raw bytea, span interval, spot point, price numeric, total numeric generated always as (price * 2) stored)`);
    await src.query(`insert into exact (tags, note, names, big, at, day, raw, span, spot, price) values
      ('[1,"a",{"b":null}]', '"text"', '{a,"b c",NULL}', '{"n":12345678901234567890}', '2026-01-02 03:04:05.123456+00', '2026-02-03', '\\x00ff', '1 mon 2 days', '(1,2)', 1.10),
      ('[]', 'null', '{}', '{}', null, null, null, null, null, null)`);
    const res = await svc.syncTable(src, dst, 'exact');
    expect(res.copied).toBe(2);
    expect(await dump(dst, 'exact')).toEqual(await dump(src, 'exact'));
  });

  it('finds a missing row that is older than the newest one here', async () => {
    await both(`create table late (id int primary key, updated_at timestamptz)`);
    await src.query(`insert into late select g, '2026-01-01'::timestamptz + g * interval '1 day' from generate_series(1, 5) g`);
    await src.query(`insert into late values (6, null)`);
    await dst.query(`insert into late values (5, '2026-01-06')`);
    await svc.syncTable(src, dst, 'late');
    expect((await dst.query(`select id from late order by id`)).rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('finds new rows when the source also lost as many, or the app here added its own', async () => {
    await both(`create table moved (id int primary key, body text)`);
    await dst.query(`insert into moved values (1, 'one'), (2, 'two'), (900, 'added here')`);
    await src.query(`insert into moved values (2, 'two'), (3, 'three')`);
    const res = await svc.syncTable(src, dst, 'moved');
    expect(res.copied).toBe(1);
    expect((await dst.query(`select id from moved order by id`)).rows.map((r) => r.id)).toEqual([1, 2, 3, 900]);
  });

  it('copies a table with many columns', async () => {
    const cols = Array.from({ length: 80 }, (_, i) => `c${i} int`).join(', ');
    await both(`create table wide (id int primary key, ${cols})`);
    await src.query(`insert into wide (id, c0, c79) select g, g, -g from generate_series(1, 1500) g`);
    expect((await svc.syncTable(src, dst, 'wide')).copied).toBe(1500);
    expect((await dst.query(`select count(*)::int as n from wide where c79 = -id`)).rows[0].n).toBe(1500);
  });

  it('matches a composite key of mixed types and leaves the rows already here alone', async () => {
    await both(`create type kind as enum ('a', 'b')`);
    await both(`create table pairs (k kind, "Ref No" uuid, at timestamptz, body text, primary key ("Ref No", k, at))`);
    await src.query(`insert into pairs select (array['a','b']::kind[])[1 + g % 2], md5(g::text)::uuid, '2026-01-01 00:00:00.000001+00', 'source' from generate_series(1, 2500) g`);
    await dst.query(`insert into pairs select (array['a','b']::kind[])[1 + g % 2], md5(g::text)::uuid, '2026-01-01 00:00:00.000001+00', 'here' from generate_series(1, 700) g`);
    expect((await svc.syncTable(src, dst, 'pairs')).copied).toBe(1800);
    const { rows } = await dst.query(`select body, count(*)::int as n from pairs group by 1 order by 1`);
    expect(rows).toEqual([{ body: 'here', n: 700 }, { body: 'source', n: 1800 }]);
  });

  it('moves the id counter past the copied rows, never back', async () => {
    await both(`create table counted (id serial primary key, body text)`);
    await src.query(`insert into counted (body) select 'x' from generate_series(1, 40)`);
    await dst.query(`insert into counted (body) select 'x' from generate_series(1, 10)`);
    await svc.syncTable(src, dst, 'counted');
    expect((await dst.query(`insert into counted (body) values ('app') returning id`)).rows[0].id).toBe(41);
    await dst.query(`select setval('counted_id_seq', 5000)`);
    await src.query(`insert into counted (id, body) values (60, 'late')`);
    await svc.syncTable(src, dst, 'counted');
    expect((await dst.query(`insert into counted (body) values ('app') returning id`)).rows[0].id).toBe(5001);
  });

  it('a table without a key is refused only when the source holds more', async () => {
    await both(`create table keyless (body text)`);
    await both(`insert into keyless values ('a')`);
    expect((await svc.syncTable(src, dst, 'keyless')).copied).toBe(0);
    await src.query(`insert into keyless values ('b')`);
    await expect(svc.syncTable(src, dst, 'keyless')).rejects.toThrow(/no primary key/);
  });
});
