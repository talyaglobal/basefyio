import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { createPinnedFetch } from './pinned-fetch';
import { SupabaseImportService } from '../projects/supabase-import.service';

/**
 * SEC-1218-37: the source project's REST client (supabase-js) used the global fetch, so it skipped
 * the import's address guard. Its fetch now resolves the host, refuses non-public addresses,
 * connects to the checked address and never follows a redirect.
 */
describe('createPinnedFetch', () => {
  let server: Server;
  let port: number;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(`${req.method} ${req.url} host=${req.headers.host}`);
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: '/internal-target' });
        res.end();
        return;
      }
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ echo: body }));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'content-range': '0-0/1' });
      res.end(JSON.stringify([{ id: 1 }]));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });
  beforeEach(() => hits.splice(0));

  // Stands in for a public name that resolved to a checked address: the connection must go there.
  const pinnedToLocal = createPinnedFetch(async () => ({ address: '127.0.0.1', family: 4 }));

  it('connects to the checked address, keeps the name as Host, and returns the response', async () => {
    const res = await pinnedToLocal(`http://source.example.test:${port}/rest/v1/items?select=*`, {
      headers: { apikey: 'k' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: 1 }]);
    expect(res.headers.get('content-range')).toBe('0-0/1');
    expect(hits).toEqual([`GET /rest/v1/items?select=* host=source.example.test:${port}`]);
  });

  it('sends a request body', async () => {
    const res = await pinnedToLocal(`http://source.example.test:${port}/rpc`, { method: 'POST', body: '{"a":1}' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ echo: '{"a":1}' });
  });

  it('answers HEAD without a body', async () => {
    const res = await pinnedToLocal(`http://source.example.test:${port}/rest/v1/items`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('never follows a redirect', async () => {
    await expect(pinnedToLocal(`http://source.example.test:${port}/redirect`)).rejects.toThrow(/redirect/);
    expect(hits).toEqual([`GET /redirect host=source.example.test:${port}`]);
  });

  it('with the default guard, refuses a non-public address before connecting', async () => {
    const guarded = createPinnedFetch();
    await expect(guarded(`http://127.0.0.1:${port}/rest/v1/items`)).rejects.toThrow(/not allowed/);
    expect(hits).toEqual([]);
  });

  it('the import REST client uses it: a private source address is never reached', async () => {
    const svc = Object.create(SupabaseImportService.prototype) as any;
    const client = svc.restClient(`http://127.0.0.1:${port}`, { Authorization: 'Bearer service', apikey: 'service' });
    const { error } = await client.from('items').select('*').retry(false);
    expect(error).toBeTruthy();
    expect(hits).toEqual([]);
  });
});
