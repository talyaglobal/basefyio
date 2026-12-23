// The import service reaches an ESM-only Keycloak client through two of its imports; only their identity matters.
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

/** Rows copied over the source's REST API keep every digit, whichever of the five reads answers. */
for (const level of ['warn', 'log', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);

const HEADERS = { Authorization: 'Bearer service', apikey: 'service' };
const ROWS = '[{"id":1234567890123456789,"price":0.12345678901234567891,"n":5,"tags":[9007199254740993,2],"doc":{"ref":9007199254740993,"s":"9007199254740993"}}]';
const CSV = 'id,price,n,tags,doc\n1234567890123456789,0.12345678901234567891,5,"{9007199254740993,2}","{""ref"":9007199254740993,""s"":""9007199254740993""}"\n';
const TYPES = { id: 'bigint', price: 'numeric', n: 'integer', tags: 'bigint[]', doc: 'jsonb' };

let server: Server;
let base = '';
let json = ROWS;
let csv = CSV;
let status = 200;

beforeAll(async () => {
  server = createServer((req, res) => {
    const wantsCsv = String(req.headers.accept).includes('text/csv');
    res.writeHead(status, { 'Content-Type': wantsCsv ? 'text/csv' : 'application/json' });
    res.end(wantsCsv ? csv : json);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  json = ROWS;
  csv = CSV;
  status = 200;
});

function service(): any {
  const svc: any = new SupabaseImportService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  Object.defineProperty(svc, 'http', { value: new HttpService(axios.create()) });
  return svc;
}

const read = (svc: any, strategy: number, sb = svc.restClient(base, HEADERS)) =>
  svc.fetchPageWithFallback(sb, base, HEADERS, 'items', Object.keys(TYPES), 0, 1000, strategy, 1);

describe('rows read over the REST API', () => {
  it.each([0, 1, 2, 3, 4])('read %i keeps the digits of ids, numerics, arrays and json', async (strategy) => {
    const svc = service();
    const page = await read(svc, strategy);
    expect(page.strategy).toBe(strategy);

    const query = jest.fn(async (..._args: any[]) => ({ rows: [] }));
    await svc.insertSingleRow({ query }, 'items', Object.keys(page.rows[0]), page.rows[0], TYPES, undefined, strategy !== 4);
    const values = query.mock.calls[query.mock.calls.length - 1][1] as unknown[];
    expect(values.map(String)).toEqual([
      '1234567890123456789',
      '0.12345678901234567891',
      '5',
      strategy === 4 ? '{9007199254740993,2}' : '{"9007199254740993","2"}',
      '{"ref":9007199254740993,"s":"9007199254740993"}',
    ]);
  });

  it('a page without such a number is not mixed up with the page before it', async () => {
    const svc = service();
    const sb = svc.restClient(base, HEADERS);
    await read(svc, 0, sb);
    json = '[{"id":7}]';
    expect((await read(svc, 0, sb)).rows).toEqual([{ id: 7 }]);
  });

  it('an error answer is still reported by its status and message', async () => {
    status = 400;
    json = '{"message":"column items.x does not exist"}';
    const svc = service();
    await expect(svc.fetchPageStrategy_HttpLimitOffset(base, HEADERS, 'items', 0, 10)).rejects.toThrow(/HTTP 400: .*does not exist/);
    await expect(svc.fetchPageStrategy_SbRange(svc.restClient(base, HEADERS), 'items', 0, 10)).rejects.toThrow(/does not exist/);
  });

  it('a CSV cell may hold line breaks, commas and quotes', async () => {
    csv = 'id,note,empty\n1,"first line\nsecond, ""quoted"" line",\n2,  padded  ,x\n';
    expect((await read(service(), 4)).rows).toEqual([
      { id: '1', note: 'first line\nsecond, "quoted" line', empty: null },
      { id: '2', note: '  padded  ', empty: 'x' },
    ]);
  });
});
