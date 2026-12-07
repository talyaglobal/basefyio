import express = require('express');
import * as http from 'http';
import { AddressInfo } from 'net';
import { bodyParseErrorHandler } from './body-parse-error.middleware';

/** #333: malformed JSON must be an HTTP 400 a browser can read (JSON, with CORS headers). */
describe('bodyParseErrorHandler', () => {
  let server: http.Server;
  let base: string;

  beforeAll(async () => {
    const app = express();
    // Same order as main.ts: CORS first, then the parser, then this handler.
    app.use((req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      next();
    });
    app.use(express.json({ limit: '1kb' }));
    app.use(bodyParseErrorHandler);
    app.post('/echo', (req: express.Request, res: express.Response) => res.json({ got: req.body }));
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  const post = (body: string) =>
    fetch(`${base}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://app.example.com' },
      body,
    });

  it('answers 400 JSON with CORS headers for a malformed body', async () => {
    const res = await post('{bad');
    expect(res.status).toBe(400);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(await res.json()).toMatchObject({ statusCode: 400, message: 'Request body is not valid JSON', code: 'invalid_json' });
  });

  it('answers 413 for a body over the limit', async () => {
    const res = await post(JSON.stringify({ a: 'x'.repeat(5000) }));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe('payload_too_large');
  });

  it('leaves a valid body alone', async () => {
    const res = await post('{"a":1}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ got: { a: 1 } });
  });

  it('passes errors that are not from a body parser on', () => {
    const next = jest.fn();
    const err = new Error('other');
    bodyParseErrorHandler(err, {} as any, { headersSent: false } as any, next);
    expect(next).toHaveBeenCalledWith(err);
  });
});
