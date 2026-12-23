import * as http from 'http';
import { AddressInfo } from 'net';
import {
  boundRequestArrival,
  isCsvRestInsert,
  isFormBody,
  isJsonBody,
  isRawStorageUpload,
  rewriteSupabasePaths,
} from './supabase-paths.middleware';

function run(url: string, method = 'GET') {
  const req: any = { url, method, headers: {}, complete: false, destroy: jest.fn(), once: jest.fn() };
  const next = jest.fn();
  rewriteSupabasePaths(req, {}, next);
  expect(next).toHaveBeenCalled();
  return req;
}

describe('rewriteSupabasePaths', () => {
  it('puts the Supabase service paths under the global prefix', () => {
    expect(run('/auth/v1/token?grant_type=password', 'POST').url).toBe('/api/auth/v1/token?grant_type=password');
    expect(run('/rest/v1/todos?select=*').url).toBe('/api/rest/v1/todos?select=*');
    expect(run('/storage/v1/object/public/a.png').url).toBe('/api/storage/v1/object/public/a.png');
    expect(run('/realtime/v1/websocket').url).toBe('/api/realtime/v1/websocket');
  });

  it('leaves every other path alone', () => {
    expect(run('/api/projects').url).toBe('/api/projects');
    expect(run('/health').url).toBe('/health');
    expect(run('/authority/v1/x').url).toBe('/authority/v1/x');
  });

  it('turns /api/p/<projectId>/… into the project headers', () => {
    const req = run('/api/p/proj_123/auth/v1/authorize?provider=google');
    expect(req.url).toBe('/api/auth/v1/authorize?provider=google');
    expect(req.headers['x-bf-project']).toBe('proj_123');
    expect(req.headers['x-project-id']).toBe('proj_123');
    expect(req.bfPathProjectId).toBe('proj_123');
  });

  it('never records a path project from client headers alone', () => {
    const req: any = { url: '/rest/v1/t', method: 'GET', headers: { 'x-project-id': 'victim', 'x-bf-project': 'victim' }, complete: true };
    rewriteSupabasePaths(req, {}, () => undefined);
    expect(req.bfPathProjectId).toBeUndefined();
  });

  it('accepts the project-scoped base without the prefix too', () => {
    const req = run('/p/proj_123/rest/v1/todos');
    expect(req.url).toBe('/api/rest/v1/todos');
    expect(req.headers['x-bf-project']).toBe('proj_123');
  });

  it('a bare project base resolves to the API root', () => {
    expect(run('/api/p/proj_123').url).toBe('/api/');
  });

  it('bounds the arrival of every request but an upload', () => {
    expect(run('/api/rest/v1/todos', 'POST').once).toHaveBeenCalled();
    expect(run('/api/storage/v1/object/photos/a.png', 'PUT').once).not.toHaveBeenCalled();
  });
});

describe('boundRequestArrival', () => {
  async function serve(handler: http.RequestListener) {
    const server = http.createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    return { server, port: (server.address() as AddressInfo).port };
  }

  it('never cuts off a response that takes longer than the bound', async () => {
    const { server, port } = await serve((req, res) => {
      boundRequestArrival(req as any, res as any, 50);
      setTimeout(() => res.end('late but whole'), 300); // six times the bound, nothing written meanwhile
    });
    try {
      const body = await new Promise<string>((resolve, reject) => {
        http.get({ port, host: '127.0.0.1', path: '/' }, (res) => {
          let b = '';
          res.on('data', (c) => (b += c));
          res.on('end', () => resolve(b));
        }).on('error', reject);
      });
      expect(body).toBe('late but whole');
    } finally {
      server.close();
    }
  });

  it('drops a request whose body never finishes arriving', async () => {
    let destroyed = false;
    const { server, port } = await serve((req, res) => {
      req.on('close', () => (destroyed = !req.complete));
      boundRequestArrival(req as any, res as any, 50);
    });
    try {
      await new Promise<void>((resolve) => {
        const req = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/', headers: { 'content-length': '100' } });
        req.on('error', () => resolve());
        req.write('only part of it');
        setTimeout(resolve, 400);
      });
      expect(destroyed).toBe(true);
    } finally {
      server.close();
    }
  });
});

describe('isRawStorageUpload', () => {
  it('is the object upload routes and nothing else', () => {
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/object/photos/a.json' })).toBe(true);
    expect(isRawStorageUpload({ method: 'PUT', url: '/storage/v1/object/photos/a.json?x=1' })).toBe(true);
    expect(isRawStorageUpload({ method: 'GET', url: '/api/storage/v1/object/photos/a.json' })).toBe(false);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/object/list/photos' })).toBe(false);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/object/sign/photos/a' })).toBe(false);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/object/move' })).toBe(false);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/object/copy' })).toBe(false);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/object/upload/sign/photos/a' })).toBe(false);
    expect(isRawStorageUpload({ method: 'PUT', url: '/api/storage/v1/object/upload/sign/photos/a' })).toBe(true);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/storage/v1/bucket' })).toBe(false);
    expect(isRawStorageUpload({ method: 'POST', url: '/api/auth/v1/token' })).toBe(false);
  });
});

describe('body predicates', () => {
  it('parse JSON and forms everywhere except on a raw upload', () => {
    expect(isJsonBody({ method: 'POST', url: '/api/auth/v1/token', headers: { 'content-type': 'application/json; charset=utf-8' } })).toBe(true);
    expect(isJsonBody({ method: 'POST', url: '/api/auth/v1/token', headers: { 'content-type': 'application/vnd.pgrst.object+json' } })).toBe(true);
    expect(isJsonBody({ method: 'POST', url: '/api/storage/v1/object/photos/data.json', headers: { 'content-type': 'application/json' } })).toBe(false);
    expect(isJsonBody({ method: 'POST', url: '/api/storage/v1/object/list/photos', headers: { 'content-type': 'application/json' } })).toBe(true);
    expect(isJsonBody({ method: 'POST', url: '/api/auth/v1/token', headers: { 'content-type': 'text/plain' } })).toBe(false);
    expect(isFormBody({ method: 'POST', url: '/api/x', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).toBe(true);
    expect(isFormBody({ method: 'PUT', url: '/api/storage/v1/object/b/f', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).toBe(false);
  });
});

describe('isCsvRestInsert (#442)', () => {
  const csv = { 'content-type': 'text/csv; charset=utf-8' };
  it('reads a text/csv body only for a POST to a REST table', () => {
    expect(isCsvRestInsert({ method: 'POST', url: '/api/rest/v1/posts', headers: csv })).toBe(true);
    expect(isCsvRestInsert({ method: 'POST', url: '/api/rest/v1/posts?columns=a,b', headers: csv })).toBe(true);
    expect(isCsvRestInsert({ method: 'POST', url: '/api/rest/v1/posts', headers: { 'content-type': 'application/json' } })).toBe(false);
    expect(isCsvRestInsert({ method: 'PATCH', url: '/api/rest/v1/posts?id=eq.1', headers: csv })).toBe(false);
    expect(isCsvRestInsert({ method: 'POST', url: '/api/rest/v1/rpc/fn', headers: csv })).toBe(false);
    expect(isCsvRestInsert({ method: 'POST', url: '/api/rest/v1/collections/posts', headers: csv })).toBe(false);
  });

  it('never swallows a storage upload of a .csv file or a function call', () => {
    expect(isCsvRestInsert({ method: 'POST', url: '/api/storage/v1/object/files/data.csv', headers: csv })).toBe(false);
    expect(isCsvRestInsert({ method: 'POST', url: '/api/functions/v1/import', headers: csv })).toBe(false);
  });
});
