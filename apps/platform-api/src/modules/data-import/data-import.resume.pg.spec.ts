/**
 * Imports that lose their worker, on a real PostgreSQL and Redis with a real queue: every row
 * arrives exactly once. Runs only with MIGRATION_PG_TEST_URL and REDIS_TEST_URL set (scratch
 * servers, never shared ones).
 */
import { Readable } from 'stream';
import { randomUUID } from 'crypto';
import { DelayedError, Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { Client } from 'pg';
import { installPgIdleErrorGuard } from '../../common/pg/pg-idle-error-guard';
import { drainState } from '../../common/utils/drain-state';
import { DataImportProcessor, type JobData } from './data-import.processor';
import { DataImportService, validateImportPlan, type TableShape } from './data-import.service';
import { ImportCheckpoint } from './lib/import-checkpoint';

const pgUrl = process.env.MIGRATION_PG_TEST_URL;
const redisUrl = process.env.REDIS_TEST_URL;
const d = pgUrl && redisUrl ? describe : describe.skip;

jest.setTimeout(60_000);

/** The worker process disappears: nothing after this point runs, no clean-up either. */
class Killed extends Error {}

d('data import: taking over a stopped job', () => {
  const suffix = randomUUID().slice(0, 8);
  const dbName = `import_resume_${suffix}`;
  const ROWS = 1_730; // four batches of 500, the last one short
  const csv = (extra: (i: number) => string = () => 'x') =>
    ['ref,name', ...Array.from({ length: ROWS }, (_, i) => `${i + 1},${extra(i + 1)}`)].join('\n');

  let admin: Client;
  let db: Client;
  let connection: Redis;
  let queue: Queue;
  const files = new Map<string, string>();
  const removed: string[] = [];
  const activity = { append: jest.fn(async () => undefined) };

  beforeAll(async () => {
    installPgIdleErrorGuard(); // as main.ts does
    admin = new Client({ connectionString: pgUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const u = new URL(pgUrl!);
    u.pathname = `/${dbName}`;
    db = new Client({ connectionString: u.toString() });
    await db.connect();
    connection = new Redis(redisUrl!, { maxRetriesPerRequest: null });
    queue = new Queue(`import-resume-${suffix}`, { connection });
  });

  afterAll(async () => {
    await queue?.obliterate({ force: true }).catch(() => undefined);
    await queue?.close();
    await connection?.quit();
    await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    drainState.reset();
    removed.length = 0;
    activity.append.mockClear();
    await db.query('DROP TABLE IF EXISTS items');
  });
  afterEach(() => {
    drainState.reset();
    jest.restoreAllMocks();
  });

  const processor = () => {
    const u = new URL(pgUrl!);
    const project = {
      dbHost: u.hostname,
      dbPort: Number(u.port),
      dbUser: decodeURIComponent(u.username),
      dbPassword: decodeURIComponent(u.password) || 'unused',
      dbName,
    };
    const p = new DataImportProcessor(
      { project: { findFirst: async () => project } } as any,
      { get: () => undefined } as any,
      activity as any,
      queue,
    );
    (p as any).minio = {
      statObject: async (_b: string, key: string) => {
        if (!files.has(key)) throw new Error('The specified key does not exist.');
        return { size: Buffer.byteLength(files.get(key)!) };
      },
      getPartialObject: async (_b: string, key: string, offset: number, length: number) =>
        Readable.from([Buffer.from(files.get(key)!).subarray(offset, offset + length)]),
      removeObject: async (_b: string, key: string) => void removed.push(key),
      putObject: async () => undefined,
    };
    return p;
  };

  const add = async (over: Partial<JobData> = {}) => {
    files.set('p/items.csv', csv());
    return queue.add('data-import', {
      projectId: 'p',
      sourceKey: 'p/items.csv',
      filename: 'items.csv',
      format: 'csv',
      targetMode: 'existing',
      tableName: 'items',
      conflictMode: 'fail',
      columns: [
        { source: 'ref', target: 'ref', type: 'integer' },
        { source: 'name', target: 'name', type: 'text' },
      ],
      ...over,
    } as JobData);
  };

  /**
   * A worker that disappears at the n-th call of a checkpoint step. Its connections are cut as
   * a killed process's are, and the catch block of the processor does not get to do anything.
   */
  const killAt = async (job: any, step: 'before' | 'after', call: number, when: 'before the call' | 'after the call') => {
    const p = processor();
    const original = ImportCheckpoint.prototype[step] as (...a: any[]) => Promise<void>;
    let n = 0;
    const spy = jest.spyOn(ImportCheckpoint.prototype, step as any).mockImplementation(async function (this: any, ...args: any[]) {
      n += 1;
      if (n === call && when === 'after the call') await original.apply(this, args);
      if (n === call) {
        await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> $2', [
          dbName,
          (db as any).processID,
        ]);
        throw new Killed();
      }
      return original.apply(this, args);
    } as any);
    const clear = jest.spyOn(ImportCheckpoint.prototype, 'clear').mockResolvedValue(undefined);
    await expect(p.process(job, 't')).rejects.toThrow();
    spy.mockRestore();
    clear.mockRestore();
  };

  const rows = async () => {
    const r = await db.query('SELECT count(*)::int AS n, count(DISTINCT ref)::int AS d FROM items');
    return r.rows[0];
  };

  it('imports a file in one go', async () => {
    await db.query('CREATE TABLE items (ref int, name text)');
    const result = await processor().process((await add()) as any, 't');
    expect(result).toMatchObject({ rowsRead: ROWS, rowsInserted: ROWS, rowsBad: 0 });
    expect(await rows()).toEqual({ n: ROWS, d: ROWS });
    expect(removed).toEqual(['p/items.csv']);
  });

  it.each([
    ['before the batch is announced', 'before', 'before the call'],
    ['between the announcement and the commit', 'before', 'after the call'],
    ['right after the commit, before it is noted', 'after', 'before the call'],
    ['after a finished batch', 'after', 'after the call'],
  ] as const)('killed %s: every row arrives exactly once', async (_name, step, when) => {
    await db.query('CREATE TABLE items (ref int, name text)');
    const job = (await add()) as any;
    await killAt(job, step, 2, when);
    const partial = (await rows()).n;
    expect([500, 1_000]).toContain(partial);

    const result = await processor().process(job, 't');
    expect(await rows()).toEqual({ n: ROWS, d: ROWS });
    expect(result).toMatchObject({ rowsRead: ROWS, rowsInserted: ROWS, rowsBad: 0 });
  });

  it('keeps the bad rows of the first run in the count and in the list', async () => {
    await db.query('CREATE TABLE items (ref int, name text CHECK (name <> $$bad$$))');
    const job = (await add()) as any;
    files.set('p/items.csv', csv((i) => (i === 7 || i === 612 || i === 1_600 ? 'bad' : 'x')));
    await killAt(job, 'after', 2, 'before the call');
    const result = await processor().process(job, 't');
    expect(await rows()).toEqual({ n: ROWS - 3, d: ROWS - 3 });
    expect(result).toMatchObject({ rowsInserted: ROWS - 3, rowsBad: 3 });
    expect(result.badRowsSample.map((b) => b.row)).toEqual([7, 612, 1_600]);
  });

  it('a deferred constraint blames its own row and not the whole batch', async () => {
    await db.query('CREATE TABLE items (ref int UNIQUE DEFERRABLE INITIALLY DEFERRED, name text)');
    await db.query("INSERT INTO items VALUES (40, 'already here')");
    const result = await processor().process((await add()) as any, 't');
    expect(result).toMatchObject({ rowsInserted: ROWS - 1, rowsBad: 1 });
    expect(result.badRowsSample[0].row).toBe(40);
  });

  it('update mode still tells new rows from replaced ones', async () => {
    await db.query('CREATE TABLE items (ref int PRIMARY KEY, name text)');
    await db.query("INSERT INTO items SELECT g, 'old' FROM generate_series(1, 30) g");
    const result = await processor().process((await add({ conflictMode: 'update', conflictColumns: ['ref'] })) as any, 't');
    expect(result).toMatchObject({ rowsInserted: ROWS - 30, rowsUpdated: 30 });
  });

  it('ids that came with the file do not collide with the next row the application adds', async () => {
    await db.query('CREATE TABLE items (ref serial PRIMARY KEY, name text)');
    await processor().process((await add()) as any, 't');
    const { rows: added } = await db.query("INSERT INTO items (name) VALUES ('from the app') RETURNING ref");
    expect(added[0].ref).toBe(ROWS + 1);
  });

  it.each(['integer', 'uuid'] as const)('a new table with ids of type %s from the file gives the next row an id of its own', async (type) => {
    const id = (i: number) => (type === 'uuid' ? `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` : String(i));
    const job = (await add({ targetMode: 'new', columns: [{ source: 'ref', target: 'id', type }, { source: 'name', target: 'name', type: 'text' }] })) as any;
    files.set('p/items.csv', ['ref,name', ...Array.from({ length: 700 }, (_, i) => `${id(i + 1)},x`)].join('\n'));
    expect(await processor().process(job, 't')).toMatchObject({ rowsInserted: 700, rowsBad: 0 });
    const { rows: added } = await db.query("INSERT INTO items (name) VALUES ('from the app') RETURNING id");
    expect(added[0].id).toEqual(type === 'uuid' ? expect.stringMatching(/^[0-9a-f-]{36}$/) : 701);
  });

  it('a sequence that is already further along stays there', async () => {
    await db.query('CREATE TABLE items (ref int GENERATED BY DEFAULT AS IDENTITY, name text)');
    await db.query("SELECT setval(pg_get_serial_sequence('items', 'ref'), 50000)");
    await processor().process((await add()) as any, 't');
    const { rows: added } = await db.query("INSERT INTO items (name) VALUES ('from the app') RETURNING ref");
    expect(added[0].ref).toBe(50_001);
  });

  it('the plan knows generated columns, keys with extra stored columns and deferrable keys', async () => {
    await db.query(`CREATE TABLE items (ref int, name text, code text, id int GENERATED ALWAYS AS IDENTITY,
      twice int GENERATED ALWAYS AS (ref * 2) STORED, UNIQUE (ref) INCLUDE (name), UNIQUE (code) DEFERRABLE)`);
    const u = new URL(pgUrl!);
    const shape: TableShape = await (DataImportService.prototype as any).describeTable.call(
      DataImportService.prototype,
      { dbHost: u.hostname, dbPort: Number(u.port), dbUser: decodeURIComponent(u.username), dbPassword: decodeURIComponent(u.password) || 'unused', dbName },
      'items',
      'public',
      'existing',
    );
    expect(shape.uniqueSets).toEqual([['ref']]);
    expect([...shape.generated!].sort()).toEqual(['id', 'twice']);
    const plan = { targetMode: 'existing', tableName: 'items', conflictMode: 'fail', columns: [{ source: 'a', target: 'id', type: 'integer' }] };
    expect(validateImportPlan(plan as any, shape).join(' ')).toContain('"id" in "public"."items" is always generated');
  });

  it('a finished import that runs again returns its result and writes nothing', async () => {
    await db.query('CREATE TABLE items (ref int, name text)');
    const job = (await add()) as any;
    const first = await processor().process(job, 't');
    files.delete('p/items.csv');
    expect(await processor().process(job, 't')).toEqual(first);
    expect(await rows()).toEqual({ n: ROWS, d: ROWS });
  });

  it('a stopping worker hands the job over, and another one finishes it with its new table', async () => {
    const job = await add({ targetMode: 'new' });
    const original = ImportCheckpoint.prototype.after;
    let calls = 0;
    jest.spyOn(ImportCheckpoint.prototype, 'after').mockImplementation(async function (this: any, ...args: any[]) {
      await (original as any).apply(this, args);
      // The table and two batches are written, then the release begins.
      if (++calls === 3) drainState.start();
    } as any);

    const failed = jest.fn();
    const stopping = processor();
    const first = new Worker(queue.name, (j, token) => stopping.process(j as any, token), { connection: connection.duplicate() });
    first.on('failed', failed);
    for (let i = 0; i < 100 && (await job.getState()) !== 'delayed'; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await job.getState()).toBe('delayed');
    await first.close();
    expect((await rows()).n).toBe(1_000);
    expect(activity.append).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();

    drainState.reset();
    await (await queue.getJob(job.id!))!.promote();
    const next = processor();
    const second = new Worker(queue.name, (j, token) => next.process(j as any, token), { connection: connection.duplicate() });
    for (let i = 0; i < 200 && (await job.getState()) !== 'completed'; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await job.getState()).toBe('completed');
    await second.close();
    expect(await rows()).toEqual({ n: ROWS, d: ROWS });
    expect((await queue.getJob(job.id!))!.returnvalue).toMatchObject({ rowsInserted: ROWS });
  });

  it('a run begun before checkpoints existed is not started over', async () => {
    await db.query('CREATE TABLE items (ref int, name text)');
    const job = (await add()) as any;
    job.attemptsStarted = 2;
    await expect(processor().process(job, 't')).rejects.toThrow('no row is written twice');
    expect((await rows()).n).toBe(0);
  });

  it('a worker that lost the job cannot write another batch', async () => {
    await db.query('CREATE TABLE items (ref int, name text)');
    const job = (await add()) as any;
    const original = ImportCheckpoint.prototype.after;
    let calls = 0;
    let other: Promise<unknown> | undefined;
    const spy = jest.spyOn(ImportCheckpoint.prototype, 'after').mockImplementation(async function (this: any, ...args: any[]) {
      await (original as any).apply(this, args);
      if (++calls === 1) {
        spy.mockRestore();
        other = processor().process(job, 't2');
        await other;
      }
    } as any);
    await expect(processor().process(job, 't1')).rejects.toThrow('continues on another worker');
    expect(await other).toMatchObject({ rowsInserted: ROWS });
    expect(await rows()).toEqual({ n: ROWS, d: ROWS });
  });

  it('a failed import of a new table still removes the table, also after a takeover', async () => {
    const job = (await add({ targetMode: 'new' })) as any;
    await killAtNewTable(job);
    files.delete('p/items.csv');
    await expect(processor().process(job, 't')).rejects.toThrow('The new table was removed');
    expect((await db.query(`SELECT to_regclass('public.items') AS t`)).rows[0].t).toBeNull();
  });

  it('imports into a table whose names have capitals, spaces and other letters', async () => {
    const odd = 'Müşteri "A" Listesi';
    const quoted = `"${odd.replace(/"/g, '""')}"`;
    await db.query(`DROP TABLE IF EXISTS ${quoted}`);
    await db.query(`CREATE TABLE ${quoted} ("createdRef" serial PRIMARY KEY, "Müşteri Adı" text)`);
    await db.query(`INSERT INTO ${quoted} ("Müşteri Adı") VALUES ('old')`);
    const job = (await add({
      tableName: odd,
      conflictMode: 'update',
      conflictColumns: ['createdRef'],
      columns: [
        { source: 'ref', target: 'createdRef', type: 'integer' },
        { source: 'name', target: 'Müşteri Adı', type: 'text' },
      ],
    })) as any;
    expect(await processor().process(job, 't')).toMatchObject({ rowsInserted: ROWS - 1, rowsUpdated: 1, rowsBad: 0 });
    expect((await db.query(`SELECT "Müşteri Adı" AS v FROM ${quoted} WHERE "createdRef" = 1`)).rows).toEqual([{ v: 'x' }]);
    // The next row of the application gets a free id.
    expect((await db.query(`INSERT INTO ${quoted} ("Müşteri Adı") VALUES ('new') RETURNING "createdRef" AS id`)).rows).toEqual([{ id: ROWS + 1 }]);
    await db.query(`DROP TABLE ${quoted}`);
  });

  /** Stopped by a release right after the table was made. */
  async function killAtNewTable(job: any) {
    const original = ImportCheckpoint.prototype.after;
    const spy = jest.spyOn(ImportCheckpoint.prototype, 'after').mockImplementation(async function (this: any, ...args: any[]) {
      await (original as any).apply(this, args);
      drainState.start();
    } as any);
    job.moveToDelayed = async () => undefined;
    await expect(processor().process(job, 't')).rejects.toBeInstanceOf(DelayedError);
    spy.mockRestore();
    drainState.reset();
    expect((await db.query(`SELECT to_regclass('public.items') AS t`)).rows[0].t).toBe('items');
  }
});
