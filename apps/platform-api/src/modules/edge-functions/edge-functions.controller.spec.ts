import { PassThrough } from 'stream';
import { readArchiveBody } from './edge-functions.controller';
import { HELLO } from './edge-functions.fakespec';

function request(body: Buffer[], headers: Record<string, string>) {
  const req: any = new PassThrough();
  req.headers = headers;
  setImmediate(() => {
    for (const b of body) req.write(b);
    req.end();
  });
  return req;
}

const status = (p: Promise<unknown>) => p.then(() => 200, (e) => e.getStatus?.() ?? e);

describe('readArchiveBody (deploy upload)', () => {
  it('reads a gzip body', async () => {
    await expect(readArchiveBody(request([HELLO], { 'content-type': 'application/gzip' }))).resolves.toEqual(HELLO);
  });

  it('refuses another media type with 415 (a JSON body was already parsed)', async () => {
    await expect(status(readArchiveBody(request([HELLO], { 'content-type': 'application/json' })))).resolves.toBe(415);
    await expect(status(readArchiveBody(request([HELLO], {})))).resolves.toBe(415);
  });

  it('refuses a declared length over the cap without reading', async () => {
    const req = request([HELLO], { 'content-type': 'application/gzip', 'content-length': String(11 * 1024 * 1024) });
    await expect(status(readArchiveBody(req))).resolves.toBe(413);
  });

  it('stops reading once the stream passes the cap', async () => {
    const chunk = Buffer.alloc(64 * 1024, 1);
    const req = request([chunk, chunk, chunk], { 'content-type': 'application/octet-stream' });
    await expect(status(readArchiveBody(req, 100 * 1024))).resolves.toBe(413);
  });
});

describe('token scopes of the control plane (R11.1)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { EdgeFunctionsController } = require('./edge-functions.controller');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { SCOPES_KEY } = require('../api-tokens/scopes.decorator');
  const scopes = (method: string) => Reflect.getMetadata(SCOPES_KEY, EdgeFunctionsController.prototype[method]);

  it.each(['create', 'update', 'deploy', 'activate'])('%s needs functions:write and secrets:write: the code it runs holds the service key and every secret', (m) => {
    expect(scopes(m)).toEqual(['functions:write', 'secrets:write']);
  });

  it('delete needs functions:write only; reads need functions:read', () => {
    expect(scopes('remove')).toEqual(['functions:write']);
    for (const m of ['capability', 'list', 'get', 'versions']) expect(scopes(m)).toEqual(['functions:read']);
  });
});
