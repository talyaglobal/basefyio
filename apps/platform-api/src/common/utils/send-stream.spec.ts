import { createServer, get, type IncomingMessage, type Server, type ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { PassThrough, Readable } from 'stream';
import { sendStream } from './send-stream';

/** A store (which can stall or drop its connection) behind an API route that passes its answer on. */
let store: Server;
let api: Server;
let storeAnswer: (res: ServerResponse) => void;
let source: IncomingMessage | undefined;
const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}/`;
const listen = (s: Server) => new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));

beforeAll(async () => {
  store = createServer((_req, res) => storeAnswer(res));
  api = createServer((_req, res) => {
    get(url(store), (up) => {
      source = up;
      res.setHeader('Content-Length', '1000000');
      sendStream(res as any, up);
    });
  });
  await Promise.all([listen(store), listen(api)]);
});
afterAll(() => {
  for (const s of [api, store]) {
    s.closeAllConnections();
    s.close();
  }
});

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};

it('a source that breaks ends the answer instead of leaving the caller waiting', async () => {
  storeAnswer = (res) => {
    res.write('part');
    setTimeout(() => res.destroy(), 20);
  };
  const outcome = await new Promise<string>((resolve) =>
    get(url(api), (res) => {
      res.resume();
      res.on('end', () => resolve('complete'));
      res.on('error', () => resolve('cut'));
    }),
  );
  expect(outcome).toBe('cut');
});

it('a caller that leaves closes the source', async () => {
  let storeClosed = false;
  storeAnswer = (res) => {
    res.on('close', () => (storeClosed = true));
    res.write('part');
  };
  const req = get(url(api), (res) => res.once('data', () => req.destroy()));
  req.on('error', () => undefined);
  await until(() => storeClosed);
  expect(source!.destroyed).toBe(true);
});

it('does not keep a source that was opened for a caller already gone', () => {
  const res: any = Object.assign(new PassThrough(), {});
  res.destroy();
  const late = Readable.from(['x']);
  sendStream(res, late);
  expect(late.destroyed).toBe(true);
});

it('sends every byte of a normal answer', async () => {
  const body = 'x'.repeat(1_000_000);
  storeAnswer = (res) => res.end(body);
  const got = await new Promise<number>((resolve) => get(url(api), (res) => {
    let n = 0;
    res.on('data', (c) => (n += c.length)).on('end', () => resolve(n));
  }));
  expect(got).toBe(1_000_000);
});
