// The import service reaches an ESM-only Keycloak client through two of its imports; only their identity matters.
jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
// The fake source below listens on loopback, which the real guard refuses; the pinned connection itself is real.
jest.mock('../flows/flow-url-guard', () => ({
  ...jest.requireActual('../flows/flow-url-guard'),
  resolveSafeUrl: jest.fn(async () => ({ address: '127.0.0.1', family: 4 })),
}));

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { gzipSync } from 'zlib';
import { AddressInfo } from 'net';
import axios from 'axios';
import { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';
import { SupabaseImportService } from './supabase-import.service';

/**
 * What a migration source can send is bounded (SEC-63, SEC-64): every answer read into memory has a size cap counted
 * on the decompressed bytes and a wall-clock limit; every object copied is limited by the bytes that arrive, the
 * bucket's limit, the plan's remaining storage and time. A fake source on loopback plays both a well-behaved project
 * and a hostile one.
 */
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

const MiB = 1024 * 1024;
const ENV_KEYS = [
  'MIGRATION_SOURCE_MAX_RESPONSE_BYTES',
  'MIGRATION_SOURCE_REQUEST_MAX_MS',
  'MIGRATION_SOURCE_MAX_OBJECT_BYTES',
  'MIGRATION_SOURCE_UNDECLARED_OBJECT_MAX_BYTES',
  'MIGRATION_SOURCE_MIN_OBJECT_BYTES_PER_S',
  'MIGRATION_SOURCE_OBJECT_WALL_BASE_MS',
  'MIGRATION_SOURCE_OBJECT_IDLE_MS',
];
afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => void;
let server: Server;
let base = '';
let route: Handler = (_req, res) => res.end('{}');
const timers = new Set<ReturnType<typeof setInterval>>();

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      (req as any).body = body;
      route(req, res, new URL(req.url ?? '/', 'http://x'));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  for (const t of timers) clearInterval(t);
  timers.clear();
});
afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
});

const HEADERS = { apikey: 'sb_secret_test', Authorization: 'Bearer sb_secret_test' };

function drip(res: ServerResponse, headers: Record<string, string | number>, everyMs: number) {
  res.writeHead(200, headers);
  const t = setInterval(() => {
    if (res.destroyed || res.writableEnded) return clearInterval(t);
    res.write('x');
  }, everyMs);
  timers.add(t);
  res.on('close', () => clearInterval(t));
}

function build(opts: { headroom?: number | null; bucketLimit?: number | null; team?: 'unreadable' | null } = {}) {
  const stored = new Map<string, number>();
  const storage = {
    createBucket: jest.fn(async () => undefined),
    listObjects: jest.fn(async () => []),
    deleteBucket: jest.fn(async () => undefined),
    storageHeadroom: jest.fn(async (teamId: string) => {
      if (teamId !== 't1') throw new Error(`unknown team ${teamId}`);
      return opts.headroom === undefined ? null : opts.headroom;
    }),
    bucketFileSizeLimit: jest.fn(async () => (opts.bucketLimit === undefined ? null : opts.bucketLimit)),
    discardIncompleteUpload: jest.fn(async () => undefined),
    // Reads the body to its end, as the object store does.
    uploadObjectStream: jest.fn(async (_p: string, _u: unknown, _b: string, path: string, stream: NodeJS.ReadableStream) => {
      let n = 0;
      for await (const chunk of stream as any) n += (chunk as Buffer).length;
      stored.set(path, n);
      return { name: path, size: n };
    }),
  };
  // The project's team is looked up by its id, as in production.
  const prisma = {
    project: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        if (opts.team === 'unreadable') throw new Error('database unavailable');
        return where.id === 'p1' ? { teamId: 't1' } : null;
      }),
    },
  };
  const svc = new SupabaseImportService(
    new HttpService(axios.create()),
    {} as any,
    {} as any,
    {} as any,
    storage as any,
    prisma as any,
    { append: jest.fn(async () => undefined) } as any,
    {} as any,
    {} as any,
    {} as any,
  );
  return { svc: svc as any, storage, stored };
}

const progress = () => ({
  database: { tables: 0, rows: 0, failedTables: [] },
  auth: { users: 0, skipped: 0 },
  storage: { buckets: 0, objects: 0 },
  warnings: [] as string[],
  tables: [],
});
// Built exactly as queue/import.processor.ts builds it: no team id.
const PROJECT = {
  id: 'p1',
  dbHost: 'db.local',
  dbPort: 5432,
  dbUser: 'u',
  dbPassword: 'pw',
  dbName: 'proj_p1',
  keycloakRealm: 'r',
  supabaseDatabasePassword: undefined,
};

describe('answers read into memory (SEC-63)', () => {
  it('a compressed answer is capped on its decompressed size', async () => {
    process.env.MIGRATION_SOURCE_MAX_RESPONSE_BYTES = String(1 * MiB);
    const bomb = gzipSync(Buffer.alloc(40 * MiB, 0x20)); // a few dozen KB on the wire
    route = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': bomb.length });
      res.end(bomb);
    };
    const { svc } = build();
    await expect(svc.fetchOpenApiSpec(base, HEADERS)).rejects.toThrow(/maxContentLength size of 1048576 exceeded/);
 }, 30_000);

  it('the REST client (supabase-js) has the same cap', async () => {
    process.env.MIGRATION_SOURCE_MAX_RESPONSE_BYTES = String(1 * MiB);
    const bomb = gzipSync(Buffer.from(`[${'{"a":1},'.repeat(4 * MiB)}{"a":1}]`));
    let requests = 0;
    route = (_req, res) => {
      requests++;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': bomb.length });
      res.end(bomb);
    };
    const { svc } = build();
    const { data, error } = await svc.restClient(base, HEADERS).from('items').select('*');
    expect(data).toBeNull();
    expect(String(error?.message)).toMatch(/maxContentLength/);
    // Not fetched again by the client's own retries.
    expect(requests).toBe(1);
  }, 30_000);

  it('a source that keeps sending slowly is stopped by the wall-clock limit', async () => {
    process.env.MIGRATION_SOURCE_REQUEST_MAX_MS = '800';
    route = (_req, res) => drip(res, { 'Content-Type': 'application/json' }, 50);
    const { svc } = build();
    const started = Date.now();
    await expect(svc.fetchOpenApiSpec(base, HEADERS)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);

  it('after one row above the cap the full page size comes back, and the skipped row is in the import warnings', async () => {
    process.env.MIGRATION_SOURCE_MAX_RESPONSE_BYTES = String(1 * MiB);
    const rows = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, body: i === 5 ? 'z'.repeat(2 * MiB) : 'y' }));
    const pages: Array<[number, number]> = [];
    route = (_req, res, url) => {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      pages.push([offset, limit]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows.slice(offset, offset + limit)));
    };
    const { svc } = build();
    const inserted: number[] = [];
    svc.insertSingleRow = jest.fn(async (_c: unknown, _t: string, _k: string[], row: { id: number }) => inserted.push(row.id));
    const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }) };
    const warnings: string[] = [];
    const res = await svc.copyTableDataFromRest(
      base,
      HEADERS,
      pool,
      'items',
      [
        { column_name: 'id', data_type: 'integer' },
        { column_name: 'body', data_type: 'text' },
      ],
      (m: string) => warnings.push(m),
    );
    expect(res.rowCount).toBe(2499);
    expect(inserted).not.toContain(6);
    // Past the row, pages are full size again rather than one row at a time for the rest of the table.
    const after = pages.filter(([offset]) => offset > 5);
    expect(after[0]).toEqual([6, 1000]);
    expect(pages.length).toBeLessThan(20);
    expect(warnings).toEqual(['Table "items": 1 row(s) larger than 1 MB were not copied.']);
  }, 60_000);

  it('a well-behaved table whose pages pass the cap is read in smaller pages, every row kept', async () => {
    process.env.MIGRATION_SOURCE_MAX_RESPONSE_BYTES = String(1 * MiB);
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, body: 'y'.repeat(100 * 1024) }));
    const pages: number[] = [];
    route = (_req, res, url) => {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      pages.push(limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows.slice(offset, offset + limit)));
    };
    const { svc } = build();
    const inserted: number[] = [];
    svc.insertSingleRow = jest.fn(async (_c: unknown, _t: string, _k: string[], row: { id: number }) => inserted.push(row.id));
    const pool = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }) };
    const res = await svc.copyTableDataFromRest(base, HEADERS, pool, 'items', [
      { column_name: 'id', data_type: 'integer' },
      { column_name: 'body', data_type: 'text' },
    ]);
    expect(res.rowCount).toBe(30);
    expect(inserted).toEqual(rows.map((r) => r.id));
    expect(pages[0]).toBe(1000);
    expect(Math.min(...pages)).toBeLessThan(10);
  }, 30_000);
});

describe('objects copied from the source (SEC-64)', () => {
  function storageSource(objects: Array<{ name: string; size?: number }>, serve: (name: string, res: ServerResponse) => void) {
    route = (req, res, url) => {
      if (url.pathname === '/storage/v1/bucket') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify([{ id: 'b', name: 'b', public: false }]));
      }
      if (url.pathname === '/storage/v1/object/list/b') {
        const { offset } = JSON.parse((req as any).body || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const list = offset ? [] : objects.map((o) => ({ id: `id-${o.name}`, name: o.name, metadata: { size: o.size ?? 0, mimetype: 'application/octet-stream' } }));
        return res.end(JSON.stringify(list));
      }
      const m = url.pathname.match(/^\/storage\/v1\/object\/b\/(.+)$/);
      if (m) return serve(decodeURIComponent(m[1]), res);
      res.writeHead(404);
      res.end();
    };
  }

  it('a listing that says size 0 does not let an unsized download run on: it is skipped above the undeclared limit', async () => {
    process.env.MIGRATION_SOURCE_UNDECLARED_OBJECT_MAX_BYTES = String(1 * MiB);
    storageSource([{ name: 'big.bin', size: 0 }, { name: 'ok.txt', size: 5 }], (name, res) => {
      if (name === 'ok.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 5 });
        return res.end('hello');
      }
      // No length, and far more than the listing said.
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(8 * MiB));
    });
    const { svc, stored, storage } = build();
    const p = progress();
    await svc.importStorage(base, HEADERS, PROJECT, p);
    expect(stored.get('ok.txt')).toBe(5);
    expect(stored.has('big.bin')).toBe(false);
    expect(p.storage.objects).toBe(1);
    expect(p.warnings.join(' ')).toMatch(/"b\/big\.bin" was skipped: it is larger than the 1 MB allowed for one object here/);
    expect(storage.discardIncompleteUpload).toHaveBeenCalledWith('p1', 'b', 'big.bin');
  }, 30_000);

  it('leaves the buckets alone that the project has and the source does not', async () => {
    storageSource([{ name: 'ok.txt', size: 5 }], (_name, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 5 });
      res.end('hello');
    });
    const { svc, storage } = build();
    await svc.importStorage(base, HEADERS, PROJECT, progress());
    expect(storage.deleteBucket).not.toHaveBeenCalled();
  });

  it("objects copied at once cannot pass the plan's remaining storage together", async () => {
    const objects = Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.bin`, size: 0 }));
    storageSource(objects, (_name, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(600 * 1024));
    });
    const { svc, stored } = build({ headroom: 2 * MiB });
    const p = progress();
    await svc.importStorage(base, HEADERS, PROJECT, p);
    const total = [...stored.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(2 * MiB);
    expect(stored.size).toBeLessThan(6);
    expect(p.warnings.join(' ')).toMatch(/Storage limit reached/);
  }, 30_000);

  it("when the plan's remaining storage cannot be read, objects are skipped with a warning and the import goes on", async () => {
    storageSource([{ name: 'a.txt', size: 5 }, { name: 'b.txt', size: 5 }], (_name, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': 5 });
      res.end('hello');
    });
    const { svc, stored } = build({ team: 'unreadable', headroom: 100 * MiB });
    const p = progress();
    await svc.importStorage(base, HEADERS, PROJECT, p);
    expect(stored.size).toBe(0);
    expect(p.storage.objects).toBe(0);
    expect(p.warnings.join(' ')).toMatch(/"b\/a\.txt" was skipped: the plan's remaining storage could not be read/);
    expect(p.warnings.join(' ')).toMatch(/"b\/b\.txt" was skipped/);
  }, 30_000);

  it("the bucket's file size limit caps the bytes, whatever the source declares", async () => {
    storageSource([{ name: 'a.bin', size: 10 }], (_name, res) => {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.alloc(3 * MiB));
    });
    const { svc, stored } = build({ bucketLimit: 1 * MiB });
    const p = progress();
    await svc.importStorage(base, HEADERS, PROJECT, p);
    expect(stored.has('a.bin')).toBe(false);
    expect(p.warnings.join(' ')).toMatch(/"b\/a\.bin" was skipped/);
  }, 30_000);

  it('an object that arrives too slowly is stopped by its wall-clock limit and the import goes on', async () => {
    process.env.MIGRATION_SOURCE_OBJECT_WALL_BASE_MS = '500';
    storageSource([{ name: 'slow.bin', size: 1000 }, { name: 'ok.txt', size: 5 }], (name, res) => {
      if (name === 'ok.txt') {
        res.writeHead(200, { 'Content-Length': 5 });
        return res.end('hello');
      }
      drip(res, { 'Content-Type': 'application/octet-stream', 'Content-Length': 1000 }, 50);
    });
    const { svc, stored } = build();
    const p = progress();
    const started = Date.now();
    await svc.importStorage(base, HEADERS, PROJECT, p);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(stored.get('ok.txt')).toBe(5);
    expect(stored.has('slow.bin')).toBe(false);
    expect(p.warnings.join(' ')).toMatch(/"b\/slow\.bin" was skipped: the source sent it too slowly/);
  }, 30_000);

  it('a well-behaved object is copied exactly as before: its stated length, type and bytes', async () => {
    storageSource([{ name: 'dir/photo.jpg', size: 2 * MiB }], (_name, res) => {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': 2 * MiB });
      res.end(Buffer.alloc(2 * MiB, 7));
    });
    const { svc, stored, storage } = build({ headroom: 100 * MiB, bucketLimit: 50 * MiB });
    const p = progress();
    await svc.importStorage(base, HEADERS, PROJECT, p);
    expect(stored.get('dir/photo.jpg')).toBe(2 * MiB);
    expect(p.warnings).toEqual([]);
    const call = storage.uploadObjectStream.mock.calls[0] as unknown[];
    expect(call[5]).toBe(2 * MiB);
    expect(call[6]).toBe('application/octet-stream');
  }, 30_000);
});
