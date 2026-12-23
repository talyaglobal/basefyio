jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
// The fake source below listens on loopback, which the real guard refuses; the pinned connection itself is real.
jest.mock('../flows/flow-url-guard', () => ({
  ...jest.requireActual('../flows/flow-url-guard'),
  resolveSafeUrl: jest.fn(async () => ({ address: '127.0.0.1', family: 4 })),
}));

import { createServer, type Server } from 'http';
import { AddressInfo } from 'net';
import axios from 'axios';
import { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';
import { SupabaseImportService } from './supabase-import.service';

/** Every page of a table is read over the REST API, however many rows the source gives at a time. */
for (const level of ['warn', 'log', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);

const HEADERS = { Authorization: 'Bearer service', apikey: 'service' };
let server: Server;
let base = '';
let rows: Record<string, any>[] = [];
let maxRows = 1000;
let refuseOrder = false;
let asked: URLSearchParams[] = [];
let paths: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url!, 'http://x');
    asked.push(u.searchParams);
    paths.push(decodeURIComponent(u.pathname));
    if (refuseOrder && u.searchParams.has('order')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end('{"message":"no order"}');
    }
    const after = u.searchParams.get('id')?.replace(/^gt\./, '');
    // Without an order the server is free to answer in any order; this one turns the rows round on every request.
    let list = u.searchParams.has('order') ? rows : [...rows.slice(asked.length % rows.length || 0), ...rows.slice(0, asked.length % rows.length || 0)];
    if (after !== undefined) list = list.filter((r) => BigInt(r.id) > BigInt(after));
    const range = /^(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
    const offset = Number(u.searchParams.get('offset') ?? range?.[1] ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? (range ? Number(range[2]) - Number(range[1]) + 1 : 1000));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(list.slice(offset, offset + Math.min(limit, maxRows))).replace(/"id":"(\d+)"/g, '"id":$1'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  asked = [];
  paths = [];
  maxRows = 1000;
  refuseOrder = false;
});

const run = async (columns: Record<string, any>[], keys: string[], table = 'items', refuse?: (values: any[]) => boolean) => {
  const svc: any = new SupabaseImportService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  Object.defineProperty(svc, 'http', { value: new HttpService(axios.create()) });
  const saved = new Map<string, any[]>();
  const statements = new Set<string>();
  let pending: any[][] = [];
  const client = {
    query: async (sql: string, values?: any[]) => {
      if (sql === 'BEGIN') pending = [];
      if (sql === 'ROLLBACK') pending.forEach((v) => saved.delete(String(v[0])));
      if (/^INSERT/.test(sql)) {
        if (refuse?.(values!)) throw new Error('value refused');
        statements.add(sql);
        saved.set(String(values![0]), values!);
        pending.push(values!);
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  const warnings: string[] = [];
  const res = await svc.copyTableDataFromRest(base, HEADERS, { connect: async () => client }, table, columns, (m: string) => warnings.push(m), { keys });
  return { res, saved, warnings, statements: [...statements] };
};
const COLUMNS = [{ column_name: 'id', data_type: 'bigint' }, { column_name: 'n', data_type: 'integer' }];
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(9007199254740993n + BigInt(i)), n: i }));

describe('pages of a table read over the REST API', () => {
  it('goes on when the source gives fewer rows at a time than asked for', async () => {
    rows = many(1250);
    maxRows = 100;
    const { res, saved } = await run(COLUMNS, ['id']);
    expect(res.rowCount).toBe(1250);
    expect(saved.size).toBe(1250);
  });

  it('continues after the last key, not by counting rows, and keeps the digits of a large id', async () => {
    rows = many(2500);
    const { saved } = await run(COLUMNS, ['id']);
    expect(saved.size).toBe(2500);
    expect(asked.every((q) => q.get('order') === 'id.asc')).toBe(true);
    expect(asked[1].get('id')).toBe(`gt.${rows[999].id}`);
    expect(asked[1].get('offset') ?? '0').toBe('0');
  });

  it('orders by every column of a composite key', async () => {
    rows = many(1100);
    const { saved } = await run(COLUMNS, ['id', 'n']);
    expect(saved.size).toBe(1100);
    expect(asked[1].get('order')).toBe('id.asc,n.asc');
    expect(asked[1].get('offset')).toBe('1000');
  });

  it('a source that refuses the order is read without it', async () => {
    rows = many(3);
    refuseOrder = true;
    const later = global.setTimeout;
    // Only the wait between two attempts is shortened.
    const waits = jest.spyOn(global, 'setTimeout').mockImplementation(((fn: any, ms: any, ...a: any[]) => later(fn, ms === 1500 ? 1 : ms, ...a)) as any);
    try {
      expect((await run(COLUMNS, ['id'])).saved.size).toBe(3);
    } finally {
      waits.mockRestore();
    }
  });

  it('asks for the table by its own name and writes to the column that is here', async () => {
    rows = [{ id: '1', 'First Name': 'Ann' }];
    const { statements, saved } = await run([{ column_name: 'id', data_type: 'bigint' }, { column_name: 'FirstName', source_name: 'First Name', data_type: 'text' }], ['id'], 'Customer List');
    expect(paths[0]).toBe('/rest/v1/Customer List');
    expect(statements).toEqual([expect.stringContaining('INSERT INTO "Customer List" ("id", "FirstName")')]);
    expect(saved.get('1')).toEqual([1, 'Ann']);
  });

  it('says how many rows were refused and why', async () => {
    rows = many(5);
    const { res, warnings } = await run(COLUMNS, ['id'], 'items', (values) => values[1] === 3);
    expect(res.rowCount).toBe(4);
    expect(warnings).toEqual(['Table "items": 1 row(s) were refused and not copied (value refused).']);
  });
});
