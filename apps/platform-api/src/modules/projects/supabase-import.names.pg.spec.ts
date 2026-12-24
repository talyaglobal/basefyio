jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
// `drop database … with (force)` can still meet a connection that is closing; the API runs with this guard too.
import '../../common/pg/install-pg-idle-error-guard';
import { SupabaseImportService } from './supabase-import.service';
import { SupabaseImportKeysService } from './supabase-import-keys.service';

/** Tables and columns keep the names they have at the source, whatever characters those hold. */
const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('import of names with other characters (real PostgreSQL)', () => {
  const names = { src: `names_src_${process.pid}`, dst: `names_dst_${process.pid}` };
  let admin: Pool;
  let src: Pool;
  let dst: Pool;
  let svc: any;
  const at = (db: string) => {
    const u = new URL(url!);
    u.pathname = `/${db}`;
    return new Pool({ connectionString: u.toString(), max: 3 });
  };
  const rows = async (p: Pool, sql: string) => (await p.query(sql)).rows;
  /** What the table loop does for one table over a direct connection. */
  const copy = async (table: string) => {
    const warnings: string[] = [];
    const target = await svc.localTableName(dst, table, (await rows(src, `select relname from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace`)).map((r) => r.relname));
    const columns = await svc.sourceColumnsOf(src, table, await svc.readLocalTableColumns(dst, target));
    const copied = await svc.copyTableDataFromDirectPostgres(src, dst, table, columns, (m: string) => warnings.push(m), target);
    return { target, copied, warnings };
  };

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

  it('copies a table and columns with spaces, accents, hyphens and quotes', async () => {
    const ddl = `create table "Customer List" (id int primary key, "First Name" text, "Montant dû (EUR)" numeric, "a-b" text, "say ""hi""" text)`;
    await src.query(ddl);
    await dst.query(ddl);
    await src.query(`insert into "Customer List" values (1, 'Ann', 12.50, 'x', 'q'), (2, null, 3, 'y', 'r')`);
    expect(await copy('Customer List')).toEqual({ target: 'Customer List', copied: 2, warnings: [] });
    expect(await rows(dst, 'select * from "Customer List" order by id')).toEqual(await rows(src, 'select * from "Customer List" order by id'));
    expect(await svc.countSourceRows(src, null, 'Customer List')).toEqual({ rows: 2, method: 'direct' });
  });

  it('a table built from the API description keeps its names, and never replaces another table', async () => {
    await dst.query('create table orderitems (id int primary key); insert into orderitems values (7)');
    const column = (column_name: string, data_type: string, extra = {}) => ({ column_name, data_type, is_nullable: 'YES', column_default: null, character_maximum_length: null, udt_name: data_type, ...extra });
    await svc.createLocalTable(dst, 'order-items', [column('Item No', 'integer', { is_primary_key: true }), column('Note', 'text')]);
    expect(await rows(dst, 'select * from orderitems')).toEqual([{ id: 7 }]);
    expect((await svc.readLocalTableColumns(dst, 'order-items')).map((c: any) => c.column_name)).toEqual(['Item No', 'Note']);
    // Both exist at the source: the one not here yet is not taken for the other.
    expect(await svc.localTableName(dst, 'order items', ['order items', 'orderitems'])).toBeNull();
  });

  it('fills a table an earlier import created under a shortened name', async () => {
    await src.query(`create table "Old Sales" (id int primary key, "Net Total" int); insert into "Old Sales" values (1, 10), (2, 20)`);
    await dst.query(`create table "OldSales" (id int primary key, "NetTotal" int, added_here text); insert into "OldSales" values (1, 10, 'mine')`);
    expect(await copy('Old Sales')).toMatchObject({ target: 'OldSales', warnings: [] });
    expect(await rows(dst, 'select * from "OldSales" order by id')).toEqual([
      { id: 1, NetTotal: 10, added_here: 'mine' },
      { id: 2, NetTotal: 20, added_here: null },
    ]);
    await src.query(`insert into "Old Sales" values (3, 30)`);
    expect((await svc.syncTable(src, dst, 'OldSales')).copied).toBe(1);
    expect(await rows(dst, 'select "NetTotal" from "OldSales" where id = 3')).toEqual([{ NetTotal: 30 }]);
  });

  it('copies points and circles, and says how many rows were refused and why', async () => {
    await src.query(`create table places (id int primary key, spot point, area circle, age int); insert into places values (1, '(1,2)', '<(0,0),3>', 5), (2, null, null, -1)`);
    await dst.query('create table places (id int primary key, spot point, area circle, age int check (age > 0))');
    const res = await copy('places');
    expect(res.copied).toBe(1);
    expect(await rows(dst, 'select spot::text, area::text from places')).toEqual([{ spot: '(1,2)', area: '<(0,0),3>' }]);
    expect(res.warnings).toEqual([expect.stringMatching(/^Table "places": 1 row\(s\) were refused and not copied \(.*check constraint/)]);
  });

  it('adds a missing primary key to such a table', async () => {
    await src.query('create table "Team Seats" ("Seat No" int primary key)');
    await dst.query('create table "Team Seats" ("Seat No" int); insert into "Team Seats" values (1), (2)');
    const keys = new SupabaseImportKeysService();
    const client = await dst.connect();
    const summary = await keys.repairPrimaryKeys(client as any, await keys.keysFromSourceCatalog(src), { tables: ['Team Seats'] }).finally(() => client.release());
    expect(summary.results).toEqual([expect.objectContaining({ status: 'added', columns: ['Seat No'] })]);
  });
});
