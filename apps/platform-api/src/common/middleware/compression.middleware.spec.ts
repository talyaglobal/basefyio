import express = require('express');
import * as http from 'http';
import * as zlib from 'zlib';
import { apiCompression, shouldCompress } from './compression.middleware';

/** The compression the public API applies (feedback #70): JSON over 1 KB, never streams or object bytes. */

const big = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `row-${i}`, note: 'lorem ipsum dolor sit amet' })) };

function build() {
  const app = express();
  app.use(apiCompression());
  app.get('/api/big', (_req, res) => void res.json(big));
  app.get('/api/small', (_req, res) => void res.json({ ok: true }));
  app.get('/api/health', (_req, res) => void res.type('text/plain').send('ok'));
  app.get('/api/projects/p1/realtime/stream', (_req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.write(`data: ${'x'.repeat(2000)}\n\n`);
    res.end();
  });
  app.get('/api/projects/p1/ai/chat', (_req, res) => {
    // an SSE route not named in the path list: the response type alone must keep it out
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.write(`data: ${'x'.repeat(2000)}\n\n`);
    res.end();
  });
  app.get('/api/projects/p1/storage/buckets/b/objects/download', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Length', String(5000));
    res.end('a'.repeat(5000));
  });
  app.get('/api/storage/v1/object/public/b/file.json', (_req, res) => void res.json(big));
  app.get('/api/image', (_req, res) => void res.type('image/png').send(Buffer.alloc(4000, 1)));
  app.get('/api/no-transform', (_req, res) => void res.set('Cache-Control', 'no-transform').json(big));
  return http.createServer(app);
}

function get(server: http.Server, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const { port } = server.address() as { port: number };
    // No automatic decoding: the raw bytes show whether the server encoded them.
    http
      .get({ port, path, headers: { 'Accept-Encoding': 'gzip, br', ...headers } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on('error', reject);
  });
}

describe('API response compression', () => {
  let server: http.Server;
  beforeAll((done) => {
    server = build().listen(0, done);
  });
  afterAll((done) => {
    server.close(done);
  });

  it('compresses a JSON body over 1 KB and the client can read it back', async () => {
    const r = await get(server, '/api/big');
    expect(['br', 'gzip']).toContain(r.headers['content-encoding']);
    expect(r.headers.vary).toMatch(/Accept-Encoding/i);
    const plain = r.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(r.body) : zlib.gunzipSync(r.body);
    expect(JSON.parse(plain.toString())).toEqual(big);
    expect(r.body.length).toBeLessThan(JSON.stringify(big).length / 4);
  });

  it('gzips when the client does not offer br', async () => {
    const r = await get(server, '/api/big', { 'Accept-Encoding': 'gzip' });
    expect(r.headers['content-encoding']).toBe('gzip');
  });

  it('leaves a body under 1 KB alone', async () => {
    const r = await get(server, '/api/small');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(r.body.toString())).toEqual({ ok: true });
  });

  it('sends the body as is to a client that offers no encoding', async () => {
    const r = await get(server, '/api/big', { 'Accept-Encoding': 'identity' });
    expect(r.headers['content-encoding']).toBeUndefined();
  });

  it('never compresses an event stream, by path or by response type', async () => {
    for (const path of ['/api/projects/p1/realtime/stream', '/api/projects/p1/ai/chat']) {
      const r = await get(server, path);
      expect(r.headers['content-encoding']).toBeUndefined();
      expect(r.body.toString()).toContain('data: xxx');
    }
  });

  it('keeps storage object bytes and their Content-Length exact', async () => {
    const dl = await get(server, '/api/projects/p1/storage/buckets/b/objects/download?path=a.txt');
    expect(dl.headers['content-encoding']).toBeUndefined();
    expect(dl.headers['content-length']).toBe('5000');
    const pub = await get(server, '/api/storage/v1/object/public/b/file.json');
    expect(pub.headers['content-encoding']).toBeUndefined();
  });

  it('skips a Range request, an image and a no-transform response', async () => {
    expect((await get(server, '/api/big', { Range: 'bytes=0-99' })).headers['content-encoding']).toBeUndefined();
    expect((await get(server, '/api/image')).headers['content-encoding']).toBeUndefined();
    expect((await get(server, '/api/no-transform')).headers['content-encoding']).toBeUndefined();
  });
});

describe('shouldCompress path rules', () => {
  const res = { getHeader: () => 'application/json' } as any;
  const req = (url: string, headers: Record<string, string> = {}) => ({ originalUrl: url, url, headers }) as any;

  it.each([
    '/api/projects/p1/realtime/stream',
    '/api/p/p1/storage/v1/object/sign/b/f.json?token=t',
    '/api/projects/p1/storage/buckets/b/objects/render?path=a.png',
    '/api/projects/p1/storage/buckets/b/upload-sessions/s1',
    '/api/p/p1/functions/v1/hello',
    '/api/socket.io/?EIO=4',
  ])('refuses %s', (url) => {
    expect(shouldCompress(req(url), res)).toBe(false);
  });

  it.each(['/api/health', '/api/projects/p1/sql/execute', '/api/auth/config'])('allows %s', (url) => {
    expect(shouldCompress(req(url), res)).toBe(true);
  });

  it('refuses a WebSocket upgrade and an SSE Accept header', () => {
    expect(shouldCompress(req('/api/x', { upgrade: 'websocket' }), res)).toBe(false);
    expect(shouldCompress(req('/api/x', { accept: 'text/event-stream' }), res)).toBe(false);
  });
});
