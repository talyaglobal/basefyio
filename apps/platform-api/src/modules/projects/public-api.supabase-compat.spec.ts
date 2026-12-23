// ProjectsService reaches an ESM-only Keycloak client through its own imports,
// which Jest cannot load. Only its identity matters for construction here.
jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../realtime-data/realtime-data.service', () => ({
  RealtimeDataService: class {
    publishChange = jest.fn();
  },
}));

import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PostgrestClient } from '@supabase/postgrest-js';
import { createClient } from '@supabase/supabase-js';
import { PrismaService } from '../../prisma/prisma.service';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { DATA_API_DISABLED, DataApiGuard } from '../../common/guards/data-api.guard';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import { ProjectsService } from './projects.service';
import { PublicApiController } from './public-api.controller';
import { PublicApiService } from './public-api.service';
import { isSupabaseCompat } from './postgrest/compat';
import { fixtureSchema } from './postgrest/test-fixtures';
import { isCsvRestInsert } from '../../common/middleware/supabase-paths.middleware';

/**
 * The real supabase-js / postgrest-js clients against the real controller.
 *
 * What a client written for Supabase needs of `/api/rest/v1` is not just the
 * query grammar — it is bare arrays, `Content-Range`, 201/204, 406 for
 * `.single()`, `{code, message, details, hint}` errors, and `rpc` returning
 * the function's value rather than rows. These tests drive the published
 * clients over HTTP at a listening Nest app, with the database replaced by a
 * scripted connection, so what is asserted is the wire, not a mock of it.
 * The last block pins that a caller without the client's headers still gets
 * `{data, count}`, `{count}`, `T[]` and the platform error body.
 */

interface Statement {
  sql: string;
  params: unknown[];
}

/** A scripted database connection: what the next statements return. */
interface ScriptedDb {
  rows: Record<string, unknown>[];
  total: number;
  fns: Record<string, unknown>[];
  fail: unknown;
  calls: Statement[];
  reset(): void;
  /** Statements other than the catalogue lookup, in order. */
  statements(): Statement[];
}

const db: ScriptedDb = {
  rows: [],
  total: 0,
  fns: [],
  fail: null,
  calls: [],
  reset() {
    db.rows = [];
    db.total = 0;
    db.fns = [];
    db.fail = null;
    db.calls = [];
  },
  statements() {
    return db.calls.filter((c) => !/FROM pg_proc|pg_catalog\.pg_attribute/.test(c.sql));
  },
};

const client = {
  query: jest.fn(async (sql: string, params: unknown[] = []) => {
    db.calls.push({ sql, params });
    // The column types of the written table (column-types.ts).
    if (/pg_catalog\.pg_attribute/.test(sql)) {
      return { rows: ['id', 'title', 'body', 'meta'].map((c) => ({ table_name: 'posts', column_name: c, is_json: c === 'meta' })), rowCount: 4 };
    }
    if (db.fail) {
      const e = db.fail;
      db.fail = null;
      throw e;
    }
    if (/COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: db.total }], rowCount: 1 };
    if (/FROM pg_proc/.test(sql)) return { rows: db.fns, rowCount: db.fns.length };
    return { rows: db.rows, rowCount: db.rows.length };
  }),
};

const PROJECT = '00000000-0000-4000-8000-000000000001';
const KEY = 'anon-key';

let app: INestApplication;
let base: string;
let realtime: { publishChange: jest.Mock };
/** The schema each transaction ran against (RlsContext.schema), and each catalogue read. */
const txSchemas: (string | undefined)[] = [];
const cacheSchemas: (string | undefined)[] = [];
/** The project's Data API setting, as DataApiGuard would read it. */
let dataApiOn = true;
/** The project's extra exposed REST schemas, as DataApiGuard leaves them on the request (#264). */
let exposedSchemas: string[] = [];
/** The project's CSV formula protection, as DataApiGuard leaves it on the request (#622). */
let csvGuard = false;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [PublicApiController],
    providers: [
      PublicApiService,
      { provide: PrismaService, useValue: {} },
      { provide: ConfigService, useValue: { get: () => undefined } },
      { provide: ProjectsService, useValue: {} },
      { provide: RealtimeDataService, useValue: { publishChange: jest.fn() } },
    ],
  })
    .overrideGuard(ApiKeyGuard)
    .useValue({
      canActivate: (ctx: any) => {
        const req = ctx.switchToHttp().getRequest();
        if (!req.headers.apikey && !req.query?.apikey) {
          // What the real guard does first; the compat filter must render it.
          const { UnauthorizedException } = require('@nestjs/common');
          throw new UnauthorizedException('Missing apikey');
        }
        const service = (req.headers.apikey ?? req.query?.apikey) === 'service-key';
        req.apiKeyPayload = service
          ? { projectId: PROJECT, role: 'service', dbRole: 'service_role', jwtClaims: undefined }
          : { projectId: PROJECT, role: 'anon', dbRole: 'anon', jwtClaims: undefined };
        req.supabaseCompat = isSupabaseCompat(req.headers);
        return true;
      },
    })
    .overrideGuard(DataApiGuard)
    .useValue({
      canActivate: (ctx: any) => {
        if (!dataApiOn) {
          const { ForbiddenException } = require('@nestjs/common');
          throw new ForbiddenException(DATA_API_DISABLED);
        }
        ctx.switchToHttp().getRequest().restExposedSchemas = exposedSchemas;
        ctx.switchToHttp().getRequest().restCsvFormulaGuard = csvGuard;
        return true;
      },
    })
    .compile();

  app = moduleRef.createNestApplication({ logger: false });
  // As main.ts: a CSV insert body is read as text (#442).
  (app as any).useBodyParser('text', { limit: '10mb', type: isCsvRestInsert });
  app.setGlobalPrefix('api');
  await app.listen(0);
  const address = app.getHttpServer().address();
  base = `http://127.0.0.1:${address.port}/api`;

  const service = moduleRef.get(PublicApiService);
  clearInterval((service as any).poolCleanupTimer);
  // The transaction wrapper is replaced, not withRls itself, so error
  // classification still runs on what the scripted connection throws.
  jest.spyOn(service as any, 'runRlsTransaction').mockImplementation((_p: any, ctx: any, fn: any) => {
    txSchemas.push(ctx.schema);
    return fn(client);
  });
  jest.spyOn((service as any).schemaCache, 'get').mockImplementation(async (...args: unknown[]) => {
    cacheSchemas.push(args[3] as string | undefined);
    const schema = fixtureSchema().schema;
    const name = args[3] as string | undefined;
    return name && name !== 'public' ? { ...schema, schema: name } : schema;
  });
  realtime = moduleRef.get(RealtimeDataService) as any;
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  db.reset();
  realtime.publishChange.mockClear();
  txSchemas.length = 0;
  cacheSchemas.length = 0;
});

const postgrest = (opts: { schema?: string } = {}) =>
  new PostgrestClient(`${base}/rest/v1`, { headers: { apikey: KEY }, schema: opts.schema ?? 'public' });

describe('a project with the Data API turned off', () => {
  afterEach(() => {
    dataApiOn = true;
  });

  it('answers 403 with the reason, in the dialect the client speaks', async () => {
    dataApiOn = false;
    const res = await postgrest().from('posts').select('id');
    expect(res.status).toBe(403);
    expect(res.error?.message).toBe(DATA_API_DISABLED);
  });
});

describe('postgrest-js — reads', () => {
  it('gets a bare array and a count from Content-Range', async () => {
    db.rows = [{ id: 1, title: 'a' }, { id: 2, title: 'b' }];
    db.total = 2;
    const res = await postgrest().from('posts').select('id,title', { count: 'exact' });
    expect(res.error).toBeNull();
    expect(res.status).toBe(200);
    expect(res.data).toEqual(db.rows);
    expect(res.count).toBe(2);
  });

  it('runs no count query unless one was asked for', async () => {
    db.rows = [{ id: 1 }];
    const res = await postgrest().from('posts').select('id');
    expect(res.count).toBeNull();
    expect(db.statements().some((s) => /COUNT\(\*\)/.test(s.sql))).toBe(false);
  });

  it('answers HEAD with the count only', async () => {
    db.total = 42;
    const res = await postgrest().from('posts').select('*', { head: true, count: 'exact' });
    expect(res.error).toBeNull();
    expect(res.data).toBeNull();
    expect(res.count).toBe(42);
    expect(db.statements()).toHaveLength(1);
    expect(db.statements()[0].sql).toMatch(/COUNT\(\*\)/);
  });

  it('answers 206 for a page that is a strict subset of the total', async () => {
    db.rows = [{ id: 1 }, { id: 2 }];
    db.total = 5;
    const res = await postgrest().from('posts').select('id', { count: 'exact' }).range(0, 1);
    expect(res.status).toBe(206);
    expect(res.count).toBe(5);
    const { sql, params } = db.statements().find((s) => !/COUNT/.test(s.sql))!;
    expect(sql).toMatch(/LIMIT \$\d+ OFFSET \$\d+/);
    expect(params).toEqual(expect.arrayContaining([2, 0]));
  });

  it('orders with Postgres’s NULLS placement, as .order() expects', async () => {
    await postgrest().from('posts').select('id').order('created_at', { ascending: false }).order('title');
    expect(db.statements()[0].sql).toMatch(/"created_at" DESC NULLS FIRST, _bf0\."title" ASC NULLS LAST/);
  });

  it('returns one object for .single() and 406 PGRST116 when there is not exactly one row', async () => {
    db.rows = [{ id: 7 }];
    const one = await postgrest().from('posts').select('id').eq('id', 7).single();
    expect(one.error).toBeNull();
    expect(one.data).toEqual({ id: 7 });

    db.rows = [];
    const none = await postgrest().from('posts').select('id').eq('id', 8).single();
    expect(none.status).toBe(406);
    expect(none.error).toEqual({
      code: 'PGRST116',
      message: 'JSON object requested, multiple (or no) rows returned',
      details: 'The result contains 0 rows',
      hint: null,
    });
  });

  it('gives .maybeSingle() null for no rows', async () => {
    const res = await postgrest().from('posts').select('id').eq('id', 8).maybeSingle();
    expect(res.error).toBeNull();
    expect(res.data).toBeNull();
  });

  it('refuses a schema other than public with 406 PGRST106', async () => {
    const res = await postgrest({ schema: 'private' }).from('posts').select('id');
    expect(res.status).toBe(406);
    expect(res.error?.code).toBe('PGRST106');
  });

  it('reads csv (#442), and refuses it on a write with 406 PGRST107', async () => {
    db.rows = [{ id: 1 }, { id: 2 }];
    const res = await postgrest().from('posts').select('id').csv();
    expect(res.status).toBe(200);
    expect(res.data).toBe('id\n1\n2');
    const write = await postgrest().from('posts').insert({ title: 'a' }).select('id').csv();
    expect(write.status).toBe(406);
    expect(write.error?.code).toBe('PGRST107');
  });

  it('reports a malformed filter as 400 PGRST100 rather than a 500', async () => {
    const res = await postgrest().from('posts').select('id').filter('id', 'nope' as any, 1);
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: 'PGRST100', message: expect.stringMatching(/Unknown operator "nope"/) });
  });

  it('reports an unknown relation as 404 PGRST205 and an unknown column as 400 42703', async () => {
    const rel = await postgrest().from('nope').select('id');
    expect(rel.status).toBe(404);
    expect(rel.error?.code).toBe('PGRST205');
    const col = await postgrest().from('posts').select('nope');
    expect(col.status).toBe(400);
    expect(col.error?.code).toBe('42703');
  });
});

describe('postgrest-js — writes', () => {
  it('inserts with 201 and no body by default', async () => {
    db.rows = [{ id: 1, title: 'a' }];
    const res = await postgrest().from('posts').insert({ title: 'a' });
    expect(res.error).toBeNull();
    expect(res.status).toBe(201);
    expect(res.data).toBeNull();
    const { sql, params } = db.statements()[0];
    expect(sql).toBe('INSERT INTO "posts" ("title") VALUES ($1) RETURNING *');
    expect(params).toEqual(['a']);
    expect(realtime.publishChange).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ type: 'INSERT', new: { id: 1, title: 'a' } }));
  });

  it('returns the rows with .select() and counts them', async () => {
    db.rows = [{ id: 1, title: 'a' }];
    const res = await postgrest().from('posts').insert({ title: 'a' }, { count: 'exact' }).select();
    expect(res.status).toBe(201);
    expect(res.data).toEqual([{ id: 1, title: 'a' }]);
    expect(res.count).toBe(1);
  });

  it('takes the union of columns across rows, filling gaps with NULL', async () => {
    await postgrest().from('posts').insert([{ title: 'a' }, { body: 'b' }]);
    const { sql, params } = db.statements()[0];
    expect(sql).toBe('INSERT INTO "posts" ("title", "body") VALUES ($1, $2), ($3, $4) RETURNING *');
    expect(params).toEqual(['a', null, null, 'b']);
  });

  it('fills gaps with DEFAULT under defaultToNull: false', async () => {
    await postgrest().from('posts').insert([{ title: 'a' }, { body: 'b' }], { defaultToNull: false });
    const { sql, params } = db.statements()[0];
    expect(sql).toBe('INSERT INTO "posts" ("title", "body") VALUES ($1, DEFAULT), (DEFAULT, $2) RETURNING *');
    expect(params).toEqual(['a', 'b']);
  });

  it('upserts on the primary key with DO UPDATE, or DO NOTHING for ignoreDuplicates', async () => {
    await postgrest().from('posts').upsert({ id: 1, title: 'a' });
    expect(db.statements()[0].sql).toBe(
      'INSERT INTO "posts" ("id", "title") VALUES ($1, $2) ON CONFLICT ("id") DO UPDATE SET "id" = EXCLUDED."id", "title" = EXCLUDED."title" RETURNING *',
    );
    db.reset();
    await postgrest().from('posts').upsert({ id: 1, title: 'a' }, { ignoreDuplicates: true, onConflict: 'title' });
    expect(db.statements()[0].sql).toBe(
      'INSERT INTO "posts" ("id", "title") VALUES ($1, $2) ON CONFLICT ("title") DO NOTHING RETURNING *',
    );
  });

  it('refuses an upsert into a table with no primary key and no on_conflict', async () => {
    const res = await postgrest().from('events').upsert({ name: 'x' });
    expect(res.status).toBe(400);
    expect(res.error?.message).toMatch(/no primary key/);
  });

  it('inserts nothing for an empty array and answers 201 []', async () => {
    const res = await postgrest().from('posts').insert([]).select();
    expect(res.status).toBe(201);
    expect(res.data).toEqual([]);
    expect(db.statements()).toHaveLength(0);
  });

  it('projects the representation through select=, embeds included, keeping full rows for realtime', async () => {
    db.rows = [{ __basefyio_raw: { id: 1, title: 'a', author_id: 9 }, id: 1, author: { name: 'n' } }];
    const res = await postgrest().from('posts').insert({ title: 'a', author_id: 9 }).select('id,author:users(name)').single();
    expect(res.error).toBeNull();
    expect(res.data).toEqual({ id: 1, author: { name: 'n' } });
    const { sql } = db.statements()[0];
    expect(sql).toMatch(/^WITH _w AS \(INSERT INTO "posts" \("title", "author_id"\) VALUES \(\$1, \$2\) RETURNING \*\) SELECT row_to_json\(_bf0\) AS "__basefyio_raw", _bf0\."id" AS "id", \(SELECT row_to_json/);
    expect(sql).toMatch(/FROM _w _bf0$/);
    expect(realtime.publishChange).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ new: { id: 1, title: 'a', author_id: 9 } }));
  });

  it('rolls back a write whose .single() did not get exactly one row', async () => {
    db.rows = [];
    const res = await postgrest().from('posts').insert({ title: 'a' }).select().single();
    expect(res.status).toBe(406);
    expect(res.error?.code).toBe('PGRST116');
    expect(realtime.publishChange).not.toHaveBeenCalled();
  });

  it('updates with 204 by default and 200 + rows with .select()', async () => {
    db.rows = [{ id: 1, title: 'b' }];
    const quiet = await postgrest().from('posts').update({ title: 'b' }).eq('id', 1);
    expect(quiet.status).toBe(204);
    expect(quiet.data).toBeNull();
    const { sql, params } = db.statements()[0];
    expect(sql).toMatch(/^UPDATE "posts" AS _bf0 SET "title" = \$2 WHERE _bf0\."id" = \$1 RETURNING \*$/);
    expect(params).toEqual(['1', 'b']);

    const loud = await postgrest().from('posts').update({ title: 'b' }).eq('id', 1).select();
    expect(loud.status).toBe(200);
    expect(loud.data).toEqual([{ id: 1, title: 'b' }]);
  });

  it('deletes with 204 by default and 200 + rows with .select()', async () => {
    db.rows = [{ id: 1 }];
    const quiet = await postgrest().from('posts').delete().eq('id', 1);
    expect(quiet.status).toBe(204);
    expect(db.statements()[0].sql).toMatch(/^DELETE FROM "posts" AS _bf0 WHERE _bf0\."id" = \$1 RETURNING \*$/);
    const loud = await postgrest().from('posts').delete({ count: 'exact' }).eq('id', 1).select();
    expect(loud.status).toBe(200);
    expect(loud.data).toEqual([{ id: 1 }]);
    expect(loud.count).toBe(1);
  });

  it('still refuses an unfiltered update or delete, in PostgREST’s error shape', async () => {
    const res = await postgrest().from('posts').delete();
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: '21000', message: expect.stringMatching(/requires at least one filter/) });
  });

  it('hands a Postgres error to the client with its SQLSTATE, details and status', async () => {
    db.fail = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "posts_pkey"',
      detail: 'Key (id)=(1) already exists.',
    };
    const res = await postgrest().from('posts').insert({ id: 1, title: 'a' });
    expect(res.status).toBe(409);
    expect(res.error).toEqual({
      code: '23505',
      message: 'duplicate key value violates unique constraint "posts_pkey"',
      details: 'Key (id)=(1) already exists.',
      hint: null,
    });
  });

  it('reports a policy denial to the anonymous role as 401 42501', async () => {
    db.fail = { code: '42501', message: 'permission denied for table posts' };
    const res = await postgrest().from('posts').insert({ title: 'a' });
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe('42501');
  });
});

describe('postgrest-js — rpc', () => {
  const scalar = { signature: 'add(a integer, b integer)', definer: false, argnames: ['a', 'b'], argmodes: [], typtype: 'b', typname: 'int4', typrelid: 0 };

  it('binds the arguments as parameters and returns a scalar bare', async () => {
    db.fns = [scalar];
    db.rows = [{ v: 3 }];
    const res = await postgrest().rpc('add', { a: 1, b: 2 });
    expect(res.error).toBeNull();
    expect(res.status).toBe(200);
    expect(res.data).toBe(3);
    const { sql, params } = db.statements()[0];
    expect(sql).toBe('SELECT "add"("a" := $1, "b" := $2) AS v');
    expect(params).toEqual([1, 2]);
  });

  it('returns a composite as one object and a SETOF as an array, with a count when asked', async () => {
    db.fns = [{ signature: 'me()', definer: false, argnames: [], argmodes: [], typtype: 'c', typname: 'users', typrelid: 5 }];
    db.rows = [{ id: 1, name: 'n' }];
    const one = await postgrest().rpc('me');
    expect(one.data).toEqual({ id: 1, name: 'n' });

    db.fns = [{ signature: 'list()', definer: false, argnames: [], argmodes: [], proretset: true, typtype: 'c', typname: 'posts', typrelid: 6 }];
    db.rows = [{ id: 1 }, { id: 2 }];
    const many = await postgrest().rpc('list', {}, { count: 'exact' });
    expect(many.data).toEqual([{ id: 1 }, { id: 2 }]);
    expect(many.count).toBe(2);
  });

  it('calls over GET with the arguments in the query string', async () => {
    db.fns = [scalar];
    db.rows = [{ v: 3 }];
    const res = await postgrest().rpc('add', { a: 1, b: 2 }, { get: true });
    expect(res.data).toBe(3);
    // A GET runs read-only: the transaction is switched before the function is called.
    const statements = db.statements();
    expect(statements[0].sql).toBe('SET TRANSACTION READ ONLY');
    expect(statements[1].params).toEqual(['1', '2']);
  });

  it('answers void with 204 and data null', async () => {
    db.fns = [{ signature: 'ping()', definer: false, argnames: [], argmodes: [], typtype: 'p', typname: 'void' }];
    const res = await postgrest().rpc('ping');
    expect(res.error).toBeNull();
    expect(res.status).toBe(204);
    expect(res.data).toBeNull();
  });

  it('reports a missing function as 404 PGRST202', async () => {
    const res = await postgrest().rpc('nope', { x: 1 });
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe('PGRST202');
    expect(res.error?.message).toBe('Could not find the function public.nope(x) in the schema cache');
  });

  it('answers Accept: text/csv (#442): rows of a SETOF, a bare value under the function name', async () => {
    db.fns = [{ signature: 'list()', definer: false, argnames: [], argmodes: [], proretset: true, typtype: 'c', typname: 'posts', typrelid: 6 }];
    db.rows = [{ id: 1, title: 'a, b' }, { id: 2, title: null }];
    const many = await postgrest().rpc('list').csv();
    expect(many.status).toBe(200);
    expect(many.data).toBe('id,title\n1,"a, b"\n2,');

    db.reset();
    db.fns = [scalar];
    db.rows = [{ v: 3 }];
    const one = await postgrest().rpc('add', { a: 1, b: 2 }, { get: true }).csv();
    expect(one.data).toBe('add\n3');
  });

  it('keeps the SECURITY DEFINER guard for the anon key when CSV is asked for', async () => {
    db.fns = [{ signature: 'secret()', definer: true, argnames: [], argmodes: [], typtype: 'b', typname: 'int4' }];
    const res = await postgrest().rpc('secret').csv();
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe('42501');
    expect(db.statements()).toHaveLength(0);
  });
});

describe('postgrest-js — CSV request bodies (#442)', () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/rest/v1/posts`, {
      method: 'POST',
      headers: { apikey: KEY, 'x-client-info': 'postgrest-js/1.0.0', 'content-type': 'text/csv', ...headers },
      body,
    });

  it('inserts the rows of a CSV body, NULL as null, values bound as parameters', async () => {
    db.rows = [{ id: 1 }, { id: 2 }];
    const res = await post('id,title\n1,"a, b"\n2,NULL\n', { prefer: 'return=representation' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual([{ id: 1 }, { id: 2 }]);
    const insert = db.statements().find((s) => s.sql.startsWith('INSERT'))!;
    expect(insert.sql).toMatch(/^INSERT INTO "posts" \("id", "title"\) VALUES \(\$1, \$2\), \(\$3, \$4\)/);
    expect(insert.params).toEqual(['1', 'a, b', '2', null]);
    expect(realtime.publishChange).toHaveBeenCalledTimes(2);
  });

  it('refuses malformed CSV with 400 PGRST102 and runs nothing', async () => {
    const res = await post('id,title\n1\n');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'PGRST102', message: 'CSV line 2 has 1 fields, the header has 2' });
    expect(db.calls).toHaveLength(0);
  });

  it('answers 400 fast for a 10 MB body of empty fields under a wide header (anon key) and runs nothing', async () => {
    const cols = 1600;
    const head = Array.from({ length: cols }, (_, i) => `c${i + 1}`).join(',');
    const body = `${head}\n${`${','.repeat(cols - 1)}\n`.repeat(Math.floor((9.5 * 1024 * 1024) / cols))}`;
    const t0 = Date.now();
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'PGRST102', message: expect.stringMatching(/more than 500000 values/) });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(db.calls).toHaveLength(0);

    const wide = await post(`${head},c1601\n${','.repeat(cols)}\n`);
    expect(wide.status).toBe(400);
    expect(await wide.json()).toMatchObject({ code: 'PGRST102', message: 'CSV header has more than 1600 columns' });

    const long = await post(`title\n"${'x'.repeat(2 * 1024 * 1024)}"\n`);
    expect(long.status).toBe(400);
    expect(await long.json()).toMatchObject({ code: 'PGRST102', message: expect.stringMatching(/value longer than 1048576 characters/) });
    expect(db.calls).toHaveLength(0);
  });
});

describe('supabase-js — the whole client, unchanged', () => {
  it('reads, writes and calls through createClient()', async () => {
    const supabase = createClient(base, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

    db.rows = [{ id: 1, title: 'a' }];
    db.total = 1;
    const read = await supabase.from('posts').select('*', { count: 'exact' }).eq('id', 1);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([{ id: 1, title: 'a' }]);
    expect(read.count).toBe(1);
    // The client's own headers are what switched the dialect.
    expect(db.statements()[0].sql).toMatch(/"id" = \$1/);

    db.reset();
    db.rows = [{ id: 2, title: 'b' }];
    const written = await supabase.from('posts').insert({ title: 'b' }).select().single();
    expect(written.status).toBe(201);
    expect(written.data).toEqual({ id: 2, title: 'b' });

    db.reset();
    db.fns = [{ signature: 'add(a integer, b integer)', definer: false, argnames: ['a', 'b'], argmodes: [], typtype: 'b', typname: 'int4', typrelid: 0 }];
    db.rows = [{ v: 3 }];
    const called = await supabase.rpc('add', { a: 1, b: 2 });
    expect(called.data).toBe(3);
    supabase.realtime.disconnect();
  });

  it('rpc() through createClient() keeps the shape of RETURNS TABLE, SETOF and scalar functions', async () => {
    const supabase = createClient(base, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const base_ = { definer: false, argmodes: [] as string[], typtype: 'b', typname: 'text', typrelid: 0 };

    // RETURNS TABLE(role text): objects keyed by the column, not bare values.
    db.fns = [{ ...base_, signature: 'effective_org_roles(p_org_id uuid)', argnames: ['p_org_id', 'role'], argmodes: ['i', 't'], proretset: true, argtypes: ['uuid'] }];
    db.rows = [{ role: 'user' }];
    const table = await supabase.rpc('effective_org_roles', { p_org_id: '11111111-1111-4111-8111-111111111111' });
    expect(table.error).toBeNull();
    expect(table.data).toEqual([{ role: 'user' }]);

    // RETURNS TABLE(a int, b text): still objects.
    db.reset();
    db.fns = [{ ...base_, signature: 'pairs()', argnames: ['a', 'b'], argmodes: ['t', 't'], proretset: true, typtype: 'p', typname: 'record' }];
    db.rows = [{ a: 1, b: 'x' }];
    expect((await supabase.rpc('pairs')).data).toEqual([{ a: 1, b: 'x' }]);

    // RETURNS SETOF text: bare values.
    db.reset();
    db.fns = [{ ...base_, signature: 'names()', argnames: [], proretset: true }];
    db.rows = [{ _r: 'a' }, { _r: 'b' }];
    expect((await supabase.rpc('names')).data).toEqual(['a', 'b']);

    // RETURNS text: one value.
    db.reset();
    db.fns = [{ ...base_, signature: 'who()', argnames: [] }];
    db.rows = [{ v: 'me' }];
    expect((await supabase.rpc('who')).data).toBe('me');
    supabase.realtime.disconnect();
  });

  it('gets the guard’s refusal in PostgREST’s shape', async () => {
    // No apikey at all; the profile header alone marks the caller as a PostgREST client.
    const res = await new PostgrestClient(`${base}/rest/v1`, { schema: 'public' }).from('posts').select('*');
    expect(res.status).toBe(401);
    expect(res.error).toEqual({ code: 'PGRST301', message: 'Missing apikey', details: null, hint: null });
  });
});

/**
 * basefyio-js and basefyio-python send none of the headers above. For them
 * nothing changes: the envelope, the write summary, the rpc rows, the error
 * body — including the live `$` fix, which they get for free.
 */
describe('a caller without the client’s headers keeps the platform contract', () => {
  const raw = (path: string, init: RequestInit = {}) =>
    fetch(`${base}/rest/v1${path}`, { ...init, headers: { apikey: KEY, 'content-type': 'application/json', ...(init.headers ?? {}) } });

  it('reads {data, count} with the count always computed', async () => {
    db.rows = [{ id: 1 }];
    db.total = 1;
    const res = await raw('/posts?select=id');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-range')).toBeNull();
    expect(await res.json()).toEqual({ data: [{ id: 1 }], count: 1 });
    expect(db.statements().some((s) => /COUNT\(\*\)/.test(s.sql))).toBe(true);
  });

  it('keeps the legacy NULLS default; an extra column of a later row is stored, an unknown key is ignored', async () => {
    await raw('/posts?order=created_at.asc');
    expect(db.statements()[0].sql).toMatch(/ASC NULLS FIRST/);
    db.reset();
    db.rows = [{ id: 1 }, { id: 2 }];
    const res = await raw('/posts', { method: 'POST', body: JSON.stringify([{ title: 'a' }, { body: 'b', nope: 1 }]) });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ count: 2 });
    expect(db.statements()[0]).toEqual({
      sql: 'INSERT INTO "posts" ("title", "body") VALUES ($1, DEFAULT), ($2, $3) RETURNING *',
      params: ['a', null, 'b'],
    });
  });

  it('writes answer {count}, or the rows under Prefer: return=representation', async () => {
    db.rows = [{ id: 1, title: 'b' }];
    const quiet = await raw('/posts?id=eq.1', { method: 'PATCH', body: JSON.stringify({ title: 'b' }) });
    expect(quiet.status).toBe(200);
    expect(await quiet.json()).toEqual({ count: 1 });
    const loud = await raw('/posts?id=eq.1', { method: 'DELETE', headers: { prefer: 'return=representation' } });
    expect(loud.status).toBe(200);
    expect(await loud.json()).toEqual([{ id: 1, title: 'b' }]);
  });

  it('rpc returns the rows as an array, with the arguments now actually bound', async () => {
    db.fns = [{ signature: 'add(a integer, b integer)', definer: false, argnames: ['a', 'b'], argmodes: [] }];
    db.rows = [{ add: 3 }];
    const res = await raw('/rpc/add', { method: 'POST', body: JSON.stringify({ a: 1, b: 2 }) });
    expect(res.status).toBe(200); // a call, not a create
    expect(await res.json()).toEqual([{ add: 3 }]);
    expect(db.statements()[0]).toEqual({ sql: 'SELECT * FROM "add"("a" := $1, "b" := $2)', params: [1, 2] });
  });

  it('turns a malformed filter into the platform 400, not a 500', async () => {
    const res = await raw('/posts?id=nope.1');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ statusCode: 400, code: 'PGRST100', message: expect.stringMatching(/Unknown operator/) });
  });

  it('gets the platform error body, with the old messages and statuses', async () => {
    const missing = await raw('/rpc/nope', { method: 'POST', body: '{}' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ statusCode: 404, code: 'PGRST202', message: 'Function "nope" not found' });

    db.fail = { code: '23505', message: 'dup', detail: 'Key (id)=(1) already exists.' };
    const dup = await raw('/posts', { method: 'POST', body: JSON.stringify({ id: 1 }) });
    expect(dup.status).toBe(409);
    const body = await dup.json();
    expect(body).toMatchObject({ statusCode: 409, message: 'Key (id)=(1) already exists.' });
    expect(Object.keys(body).sort()).toEqual(['message', 'statusCode', 'timestamp']);

    const unauth = await fetch(`${base}/rest/v1/posts`);
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toMatchObject({ statusCode: 401, message: 'Missing apikey' });
  });

  it('upserts with Prefer: resolution= on the primary key or on_conflict', async () => {
    db.rows = [{ id: 1 }];
    const merge = await raw('/posts', {
      method: 'POST',
      headers: { prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ id: 1, title: 'a' }),
    });
    expect(merge.status).toBe(201);
    expect(await merge.json()).toEqual({ count: 1 });
    expect(db.statements()[0].sql).toBe(
      'INSERT INTO "posts" ("id", "title") VALUES ($1, $2) ON CONFLICT ("id") DO UPDATE SET "id" = EXCLUDED."id", "title" = EXCLUDED."title" RETURNING *',
    );
    db.reset();
    await raw('/posts?on_conflict=title', {
      method: 'POST',
      headers: { prefer: 'resolution=ignore-duplicates' },
      body: JSON.stringify({ id: 1, title: 'a' }),
    });
    expect(db.statements()[0].sql).toBe(
      'INSERT INTO "posts" ("id", "title") VALUES ($1, $2) ON CONFLICT ("title") DO NOTHING RETURNING *',
    );
  });

  it('refuses an upsert with no conflict target as a 400 in the platform body', async () => {
    const res = await raw('/events', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ name: 'x' }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ statusCode: 400, message: expect.stringMatching(/no primary key/) });
  });

  it('answers Prefer: return=minimal with no body', async () => {
    db.rows = [{ id: 1 }];
    const created = await raw('/posts', { method: 'POST', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ title: 'a' }) });
    expect([created.status, await created.text()]).toEqual([201, '']);
    const changed = await raw('/posts?id=eq.1', { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ title: 'b' }) });
    expect([changed.status, await changed.text()]).toEqual([204, '']);
    const gone = await raw('/posts?id=eq.1', { method: 'DELETE', headers: { prefer: 'return=minimal' } });
    expect([gone.status, await gone.text()]).toEqual([204, '']);
  });

  it('shapes a POST representation with select=', async () => {
    db.rows = [{ __basefyio_raw: { id: 1, title: 'a' }, id: 1 }];
    const res = await raw('/posts?select=id', { method: 'POST', headers: { prefer: 'return=representation' }, body: JSON.stringify({ title: 'a' }) });
    expect(await res.json()).toEqual([{ id: 1 }]);
    expect(db.statements()[0].sql).toMatch(/^WITH _w AS \(INSERT INTO "posts" \("title"\) VALUES \(\$1\) RETURNING \*\) SELECT /);
    expect(realtime.publishChange).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ new: { id: 1, title: 'a' } }));
  });

  it('refuses a limit or offset that is not a whole number instead of ignoring it', async () => {
    for (const q of ['limit=abc', 'limit=-1', 'offset=-5', 'limit=']) {
      const res = await raw(`/posts?${q}`);
      expect([q, res.status]).toEqual([q, 400]);
      expect(await res.json()).toMatchObject({ message: expect.stringMatching(/non-negative integer/) });
    }
  });

  it('serves a Range header and refuses an Accept it cannot honour', async () => {
    await raw('/posts', { headers: { 'range-unit': 'items', range: '5-9' } });
    expect(db.statements()[0].params).toEqual([5, 5]);
    const geo = await raw('/posts', { headers: { accept: 'application/geo+json' } });
    expect(geo.status).toBe(406);
  });

  it('reads rows as CSV for Accept: text/csv (#442)', async () => {
    db.rows = [{ id: 1, title: 'a, b' }, { id: 2, title: null }];
    const csv = await raw('/posts?select=id,title', { headers: { accept: 'text/csv' } });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(await csv.text()).toBe('id,title\n1,"a, b"\n2,');
  });

  it('CSV neutralises formula cells only for a project that turned it on (#622)', async () => {
    const accept = { headers: { accept: 'text/csv' } };
    db.fns = [{ signature: 'list()', definer: false, argnames: [], argmodes: [] }];
    db.rows = [{ id: -1, title: '=1+1' }];
    const read = async () => [
      await (await raw('/posts?select=id,title', accept)).text(),
      (await postgrest().from('posts').select('id,title').csv()).data,
      await (await raw('/rpc/list', { method: 'POST', ...accept, body: '{}' })).text(),
    ];
    const rawCsv = 'id,title\n-1,=1+1';
    expect(await read()).toEqual([rawCsv, rawCsv, rawCsv]);
    csvGuard = true;
    try {
      const guarded = "id,title\n-1,'=1+1";
      expect(await read()).toEqual([guarded, guarded, guarded]);
      expect((await (await raw('/posts?select=id,title')).json()).data).toEqual([{ id: -1, title: '=1+1' }]);
    } finally {
      csvGuard = false;
    }
  });

  it('answers an rpc with Accept: text/csv as CSV (#442)', async () => {
    db.fns = [{ signature: 'add(a integer, b integer)', definer: false, argnames: ['a', 'b'], argmodes: [] }];
    db.rows = [{ add: 3 }];
    const res = await raw('/rpc/add', { method: 'POST', headers: { accept: 'text/csv' }, body: JSON.stringify({ a: 1, b: 2 }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(await res.text()).toBe('add\n3');
  });

  it('inserts the rows of a Content-Type: text/csv body and answers {count} (#442)', async () => {
    db.rows = [{ id: 1 }, { id: 2 }];
    const res = await raw('/posts', { method: 'POST', headers: { 'content-type': 'text/csv; charset=utf-8' }, body: 'title\na\nNULL\n' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ count: 2 });
    expect(db.statements()[0]).toEqual({ sql: 'INSERT INTO "posts" ("title") VALUES ($1), ($2) RETURNING *', params: ['a', null] });
    const bad = await raw('/posts', { method: 'POST', headers: { 'content-type': 'text/csv' }, body: 'a,a\n1,2' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ statusCode: 400, message: 'CSV header names a column twice' });
  });
});

describe('exposed schemas and profile headers (#264)', () => {
  afterEach(() => {
    exposedSchemas = [];
  });

  it('keeps today\'s behaviour by default: public only, bare table names, no schema in the context', async () => {
    db.rows = [{ id: 1 }];
    const res = await postgrest().from('posts').select('id');
    expect(res.error).toBeNull();
    expect(txSchemas).toEqual([undefined]);
    expect(cacheSchemas).toEqual([undefined]);
    expect(db.statements()[0].sql).toMatch(/FROM "posts" /);
    expect(db.statements()[0].sql).not.toMatch(/"public"\./);

    const other = await postgrest({ schema: 'r6s' }).from('posts').select('id');
    expect(other.status).toBe(406);
    expect(other.error?.code).toBe('PGRST106');
    expect(other.error?.message).toBe('The schema must be one of the following: public');
  });

  it('reads an exposed schema chosen with Accept-Profile, schema-qualified', async () => {
    exposedSchemas = ['r6s'];
    db.rows = [{ id: 1 }];
    const res = await postgrest({ schema: 'r6s' }).from('posts').select('id');
    expect(res.error).toBeNull();
    expect(res.data).toEqual([{ id: 1 }]);
    expect(txSchemas).toEqual(['r6s']);
    expect(cacheSchemas).toEqual(['r6s']);
    expect(db.statements()[0].sql).toMatch(/FROM "r6s"\."posts" /);
  });

  it('embeds within the chosen schema', async () => {
    exposedSchemas = ['r6s'];
    db.rows = [];
    const res = await postgrest({ schema: 'r6s' }).from('posts').select('id,author:users(name)');
    expect(res.error).toBeNull();
    expect(db.statements()[0].sql).toMatch(/FROM "r6s"\."users" /);
    expect(db.statements()[0].sql).not.toMatch(/FROM "users" /);
  });

  it('writes with Content-Profile, and does not broadcast rows of another schema on realtime', async () => {
    exposedSchemas = ['r6s'];
    db.rows = [{ id: 1, title: 'a' }];
    const ins = await postgrest({ schema: 'r6s' }).from('posts').insert({ title: 'a' });
    expect(ins.error).toBeNull();
    const upd = await postgrest({ schema: 'r6s' }).from('posts').update({ title: 'b' }).eq('id', 1);
    expect(upd.error).toBeNull();
    const del = await postgrest({ schema: 'r6s' }).from('posts').delete().eq('id', 1);
    expect(del.error).toBeNull();
    const sql = db.statements().map((st) => st.sql);
    expect(sql[0]).toMatch(/^INSERT INTO "r6s"\."posts" /);
    expect(sql[1]).toMatch(/^UPDATE "r6s"\."posts" AS /);
    expect(sql[2]).toMatch(new RegExp('^DELETE FROM "r6s"\\."posts" AS '));
    expect(txSchemas).toEqual(['r6s', 'r6s', 'r6s']);
    expect(realtime.publishChange).not.toHaveBeenCalled();
  });

  it('still broadcasts public writes', async () => {
    exposedSchemas = ['r6s'];
    db.rows = [{ id: 1, title: 'a' }];
    const res = await postgrest().from('posts').insert({ title: 'a' });
    expect(res.error).toBeNull();
    expect(db.statements()[0].sql).toMatch(/^INSERT INTO "posts" /);
    expect(realtime.publishChange).toHaveBeenCalled();
  });

  it('calls a function of the chosen schema, looked up there', async () => {
    exposedSchemas = ['r6s'];
    db.fns = [{ signature: 'r6s.add(a integer, b integer)', definer: false, argnames: ['a', 'b'], argmodes: [], argtypes: ['integer', 'integer'], typtype: 'b', typname: 'int4', typrelid: 0 }];
    db.rows = [{ v: 3 }];
    const res = await postgrest({ schema: 'r6s' }).rpc('add', { a: 1, b: 2 });
    expect(res.error).toBeNull();
    expect(res.data).toBe(3);
    const lookup = db.calls.find((c) => /FROM pg_proc/.test(c.sql))!;
    expect(lookup.sql).toMatch(/n\.nspname = \$2/);
    expect(lookup.params).toEqual(['add', 'r6s']);
    expect(db.statements()[0].sql).toMatch(/"r6s"\."add"\(/);
  });

  it('looks functions up in public by default', async () => {
    db.fns = [{ signature: 'add(a integer, b integer)', definer: false, argnames: ['a', 'b'], argmodes: [], argtypes: ['integer', 'integer'], typtype: 'b', typname: 'int4', typrelid: 0 }];
    db.rows = [{ v: 3 }];
    await postgrest().rpc('add', { a: 1, b: 2 });
    const lookup = db.calls.find((c) => /FROM pg_proc/.test(c.sql))!;
    expect(lookup.params).toEqual(['add', 'public']);
    expect(db.statements()[0].sql).toMatch(/^SELECT "add"\(/);
  });

  it('refuses a schema that is not listed with 406 PGRST106 naming the listed ones', async () => {
    exposedSchemas = ['r6s'];
    const res = await postgrest({ schema: 'billing' }).from('posts').select('id');
    expect(res.status).toBe(406);
    expect(res.error?.code).toBe('PGRST106');
    expect(res.error?.message).toBe('The schema must be one of the following: public, r6s');
    expect(db.calls).toHaveLength(0);
  });

  it('never serves a system schema, even if one reached the stored setting', async () => {
    exposedSchemas = ['auth', 'pg_catalog', 'information_schema', 'r6s'];
    for (const schema of ['auth', 'pg_catalog', 'information_schema']) {
      const res = await postgrest({ schema }).from('users').select('id');
      expect(res.status).toBe(406);
      expect(res.error?.message).toBe('The schema must be one of the following: public, r6s');
    }
    expect(db.calls).toHaveLength(0);
  });

  it('matches the header exactly: case and quoting tricks are refused', async () => {
    exposedSchemas = ['r6s'];
    for (const schema of ['R6S', ' r6s"', 'r6s;select 1', '"r6s"']) {
      const res = await fetch(`${base}/rest/v1/posts?select=id`, { headers: { apikey: KEY, 'Accept-Profile': schema } });
      expect(res.status).toBe(406);
    }
    expect(db.calls).toHaveLength(0);
  });

  it('checks Content-Profile, not Accept-Profile, on a write', async () => {
    exposedSchemas = ['r6s'];
    const res = await fetch(`${base}/rest/v1/posts`, {
      method: 'POST',
      headers: { apikey: KEY, 'Accept-Profile': 'r6s', 'Content-Profile': 'auth', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'a' }),
    });
    expect(res.status).toBe(406);
    expect(db.calls).toHaveLength(0);
  });
});

describe('OpenAPI description at the root (#442)', () => {
  const columns = [
    { table: 'posts', tableType: 'BASE TABLE', column: 'id', dataType: 'bigint', udtName: 'int8', nullable: false, hasDefault: true, primaryKey: true },
    { table: 'posts', tableType: 'BASE TABLE', column: 'title', dataType: 'text', udtName: 'text', nullable: false, hasDefault: false, primaryKey: false },
  ];

  it('is served to the secret key, from the schema as that role sees it', async () => {
    db.rows = columns;
    const res = await fetch(`${base}/rest/v1/`, { headers: { apikey: 'service-key', 'x-forwarded-host': 'api.example.test' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/openapi\+json/);
    const doc = await res.json();
    expect(doc).toMatchObject({ swagger: '2.0', host: 'api.example.test', basePath: '/api/rest/v1' });
    expect(doc.definitions.posts).toMatchObject({ required: ['title'], properties: { id: { type: 'integer', format: 'bigint' } } });
    expect(Object.keys(doc.paths)).toEqual(['/', '/posts']);
    expect(db.calls[0].params).toEqual(['public']);
  });

  it('lists the functions the secret key may execute under /rpc (#442)', async () => {
    db.rows = columns;
    db.fns = [
      { name: 'add', definer: false, volatility: 'i', argnames: ['a', 'b'], argmodes: [], argtypes: ['integer', 'integer'], pronargdefaults: 0 },
      { name: 'wipe', definer: true, volatility: 'v', argnames: [], argmodes: [], argtypes: [], pronargdefaults: 0 },
    ];
    const res = await fetch(`${base}/rest/v1/`, { headers: { apikey: 'service-key' } });
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(Object.keys(doc.paths)).toEqual(['/', '/posts', '/rpc/add', '/rpc/wipe']);
    expect(doc.paths['/rpc/add'].post.parameters[0].schema.required).toEqual(['a', 'b']);
    expect(doc.paths['/rpc/wipe'].post.description).toMatch(/SECURITY DEFINER/);
    const fnQuery = db.calls.find((c) => /FROM pg_proc/.test(c.sql))!;
    expect(fnQuery.sql).toMatch(/has_function_privilege\(p\.oid, 'EXECUTE'\)/);
    expect(fnQuery.params).toEqual(['public']);
  });

  it('refuses the public key, in both dialects', async () => {
    const plain = await fetch(`${base}/rest/v1/`, { headers: { apikey: KEY } });
    expect(plain.status).toBe(403);
    const pg = await fetch(`${base}/rest/v1/`, { headers: { apikey: KEY, 'x-client-info': 'postgrest-js/1.0.0' } });
    expect(pg.status).toBe(403);
    expect(db.calls).toHaveLength(0);
  });
});
