import { describe, expect, it } from 'vitest';
import { StorageBucketApi, StorageClient } from './storage';

interface Call {
  path: string;
  method: string;
  headers?: Record<string, string>;
  body?: unknown;
}

type Handler = (call: Call, index: number) => Promise<unknown> | unknown;

/** A stand-in for BasefyioFetchClient that records calls and lets each test script the answers. */
function fakeHttp(handle: Handler) {
  const calls: Call[] = [];
  const http = {
    getBaseUrl: () => 'https://api.example.com/api',
    getApiKey: () => 'anon key',
    async json(path: string, init: any = {}) {
      const call = { path, method: init.method ?? 'GET', headers: init.headers, body: init.body };
      calls.push(call);
      return handle(call, calls.length - 1);
    },
    async request(path: string, init: any = {}) {
      const call = { path, method: init.method ?? 'GET', headers: init.headers, body: init.body };
      calls.push(call);
      return handle(call, calls.length - 1);
    },
  };
  return { http: http as never, calls };
}

const BASE = '/projects/project-1/storage/buckets/avatars';

function session(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 's1',
    bucket: 'avatars',
    path: 'big.bin',
    offset: 0,
    size: 10,
    chunkSize: 4,
    contentType: 'application/octet-stream',
    status: 'active',
    expiresAt: '2026-10-21T00:00:00Z',
    ...overrides,
  };
}

/** A PATCH answer the way the API sends it: 200 + the session with its new offset. */
function patched(offset: number) {
  return {
    data: session({ offset }),
    response: new Response(null, { status: 200, headers: { 'Upload-Offset': String(offset) } }),
  };
}

const stored = { name: 'big.bin', size: 10, contentType: 'application/octet-stream', lastModified: 'x', etag: 'e' };

function bucket(http: never) {
  return new StorageBucketApi(http, 'project-1', 'avatars');
}

describe('getPublicUrl', () => {
  const { http } = fakeHttp(() => undefined);

  it('without a transform is the download URL carrying the public key', () => {
    expect(bucket(http).getPublicUrl('folder/a b.png')).toBe(
      'https://api.example.com/api/projects/project-1/storage/buckets/avatars/objects/download?path=folder%2Fa%20b.png&apikey=anon%20key',
    );
  });

  it('with a transform points at the render route and carries the public key', () => {
    expect(bucket(http).getPublicUrl('a.png', { transform: { width: 200, format: 'webp' } })).toBe(
      'https://api.example.com/api/projects/project-1/storage/buckets/avatars/objects/render?path=a.png&width=200&format=webp&apikey=anon%20key',
    );
  });

  it('emits the options in a fixed order and skips the ones not given', () => {
    const url = bucket(http).getPublicUrl('a.png', {
      transform: { fit: 'inside', quality: 70, height: 100, width: undefined },
    });
    expect(url).toContain('/objects/render?path=a.png&height=100&quality=70&fit=inside&apikey=');
    expect(url).not.toContain('width=');
  });

  it('treats an empty transform object like no transform', () => {
    expect(bucket(http).getPublicUrl('a.png', {})).toBe(bucket(http).getPublicUrl('a.png'));
  });
});

describe('uploadResumable', () => {
  const bytes = new Uint8Array(10).map((_, i) => i);

  it('opens a session, sends every chunk at the right offset and completes', async () => {
    const progress: number[] = [];
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST' && call.path === `${BASE}/upload-sessions`) return session();
      if (call.method === 'PATCH') {
        const offset = Number(call.headers!['Upload-Offset']);
        return patched(offset + (call.body as Blob).size);
      }
      if (call.method === 'POST' && call.path.endsWith('/complete')) return stored;
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });

    const { data, error } = await bucket(http).uploadResumable('big.bin', bytes, {
      contentType: 'application/octet-stream',
      onProgress: (p) => progress.push(p.percent),
    });

    expect(error).toBeNull();
    expect(data).toEqual({ ...stored, sessionId: 's1' });

    const create = calls[0];
    expect(JSON.parse(create.body as string)).toEqual({ path: 'big.bin', size: 10, contentType: 'application/octet-stream' });

    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches.map((c) => c.headers!['Upload-Offset'])).toEqual(['0', '4', '8']);
    expect(patches.map((c) => (c.body as Blob).size)).toEqual([4, 4, 2]);
    expect(patches.every((c) => c.headers!['Content-Type'] === 'application/offset+octet-stream')).toBe(true);
    expect(calls[calls.length - 1]).toMatchObject({ method: 'POST', path: `${BASE}/upload-sessions/s1/complete` });
    expect(progress).toEqual([0, 40, 80, 100]);
  });

  it('re-reads the offset after a 409 and continues from there', async () => {
    let failedOnce = false;
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST' && call.path === `${BASE}/upload-sessions`) return session();
      if (call.method === 'PATCH') {
        const offset = Number(call.headers!['Upload-Offset']);
        if (offset === 4 && !failedOnce) {
          failedOnce = true;
          throw { message: 'Upload offset mismatch', status: 409 };
        }
        return patched(offset + (call.body as Blob).size);
      }
      if (call.method === 'GET') return session({ offset: 8 }); // the server had already stored chunk 2
      if (call.path.endsWith('/complete')) return stored;
      throw new Error('unexpected');
    });

    const { data, error } = await bucket(http).uploadResumable('big.bin', bytes, { retryDelayMs: 1 });

    expect(error).toBeNull();
    expect(data?.sessionId).toBe('s1');
    const patches = calls.filter((c) => c.method === 'PATCH').map((c) => c.headers!['Upload-Offset']);
    expect(patches).toEqual(['0', '4', '8']);
    expect(calls.some((c) => c.method === 'GET' && c.path === `${BASE}/upload-sessions/s1`)).toBe(true);
  });

  it('gives up after maxRetries consecutive failures', async () => {
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST') return session();
      if (call.method === 'PATCH') throw { message: 'gateway', status: 502 };
      if (call.method === 'GET') return session({ offset: 0 });
      throw new Error('unexpected');
    });

    const { data, error } = await bucket(http).uploadResumable('big.bin', bytes, { maxRetries: 2, retryDelayMs: 1 });

    expect(data).toBeNull();
    expect(error).toEqual({ message: 'gateway', status: 502 });
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(3);
  });

  it('survives a connection that is still down when the offset is read again', async () => {
    let down = 0;
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST' && call.path === `${BASE}/upload-sessions`) return session();
      if (call.path.endsWith('/complete')) return stored;
      const offset = Number(call.headers?.['Upload-Offset']);
      if ((call.method === 'PATCH' && offset === 4 && down === 0) || (down > 0 && down < 3)) {
        down++;
        throw new TypeError('fetch failed');
      }
      if (call.method === 'PATCH') return patched(offset + (call.body as Blob).size);
      return session({ offset: 4 });
    });

    const { data, error } = await bucket(http).uploadResumable('big.bin', bytes, { retryDelayMs: 1 });

    expect(error).toBeNull();
    expect(data?.sessionId).toBe('s1');
    const patches = calls.filter((c) => c.method === 'PATCH').map((c) => c.headers!['Upload-Offset']);
    expect(patches[patches.length - 1]).toBe('8');
  });

  it('stops when the session is gone while the connection comes back', async () => {
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST') return session();
      if (call.method === 'PATCH') throw new TypeError('fetch failed');
      throw { message: 'Upload session not found', status: 404 };
    });

    const { error } = await bucket(http).uploadResumable('big.bin', bytes, { retryDelayMs: 1 });

    expect(error).toEqual({ message: 'Upload session not found', status: 404 });
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });

  it('does not retry a request the server called wrong', async () => {
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST') return session();
      if (call.method === 'PATCH') throw { message: 'not yours', status: 403 };
      throw new Error('unexpected');
    });

    const { error } = await bucket(http).uploadResumable('big.bin', bytes, { retryDelayMs: 1 });

    expect(error?.status).toBe(403);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });

  it('aborts the session when the signal fires', async () => {
    const controller = new AbortController();
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST') return session();
      if (call.method === 'PATCH') {
        controller.abort();
        const offset = Number(call.headers!['Upload-Offset']);
        return patched(offset + (call.body as Blob).size);
      }
      if (call.method === 'DELETE') return { id: 's1', status: 'aborted' };
      throw new Error('unexpected');
    });

    const { data, error } = await bucket(http).uploadResumable('big.bin', bytes, { signal: controller.signal });

    expect(data).toBeNull();
    expect(error?.message).toBe('Upload aborted');
    expect(calls.some((c) => c.method === 'DELETE' && c.path === `${BASE}/upload-sessions/s1`)).toBe(true);
    expect(calls.some((c) => c.path.endsWith('/complete'))).toBe(false);
  });

  it('resumeUpload continues from the stored offset and refuses a file of the wrong size', async () => {
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'GET') return session({ offset: 8 });
      if (call.method === 'PATCH') return patched(10);
      if (call.path.endsWith('/complete')) return stored;
      throw new Error('unexpected');
    });

    const ok = await bucket(http).resumeUpload('s1', bytes);
    expect(ok.error).toBeNull();
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.headers!['Upload-Offset'])).toEqual(['8']);

    const wrong = await bucket(http).resumeUpload('s1', new Uint8Array(3));
    expect(wrong.error).toEqual({ message: 'File is 3 bytes but the session expects 10', status: 400 });
  });

  it('exposes the session primitives', async () => {
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'POST') return session({ chunkSize: 8 * 1024 * 1024 });
      if (call.method === 'GET') return session({ offset: 3 });
      if (call.method === 'DELETE') return { id: 's1', status: 'aborted' };
      throw new Error('unexpected');
    });
    const b = bucket(http);
    expect((await b.createUploadSession('a.bin', 100, { chunkSize: 8 * 1024 * 1024 })).data?.chunkSize).toBe(8 * 1024 * 1024);
    expect(JSON.parse(calls[0].body as string)).toEqual({ path: 'a.bin', size: 100, chunkSize: 8 * 1024 * 1024 });
    expect((await b.getUploadSession('s1')).data?.offset).toBe(3);
    expect((await b.abortUpload('s1')).data).toEqual({ id: 's1', status: 'aborted' });
  });
});

describe('bucket limits', () => {
  it('createBucket sends the limits only when given', async () => {
    const { http, calls } = fakeHttp(() => ({ id: 'b', name: 'photos' }));
    const client = new StorageClient(http, 'project-1');
    await client.createBucket('photos', { fileSizeLimit: '5MB', allowedMimeTypes: ['image/*'] });
    await client.createBucket('plain');
    expect(JSON.parse(calls[0].body as string)).toEqual({
      name: 'photos',
      public: false,
      fileSizeLimit: '5MB',
      allowedMimeTypes: ['image/*'],
    });
    expect(JSON.parse(calls[1].body as string)).toEqual({ name: 'plain', public: false });
  });

  it('updateBucket sends only the fields named, and null to clear a limit', async () => {
    const { http, calls } = fakeHttp(() => ({ fileSizeLimit: null, allowedMimeTypes: ['image/png'] }));
    const client = new StorageClient(http, 'project-1');
    const res = await client.updateBucket('avatars', { fileSizeLimit: null, allowedMimeTypes: ['image/png'] });
    expect(res.data).toEqual({ fileSizeLimit: null, allowedMimeTypes: ['image/png'] });
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: BASE });
    expect(JSON.parse(calls[0].body as string)).toEqual({ fileSizeLimit: null, allowedMimeTypes: ['image/png'] });
    await client.updateBucket('avatars', { public: true });
    expect(JSON.parse(calls[1].body as string)).toEqual({ public: true });
  });
});

describe('access rules', () => {
  it('reads, sets and removes bucket rules through the service-key routes', async () => {
    const { http, calls } = fakeHttp((call) => {
      if (call.method === 'GET') return [{ id: 'p', bucket: 'avatars', pathPrefix: '', mode: 'owner-only' }];
      if (call.method === 'PUT') return { id: 'p', bucket: 'avatars', pathPrefix: 'private/', mode: 'authenticated-read' };
      if (call.method === 'DELETE') return { removed: 1 };
      throw new Error('unexpected');
    });
    const client = new StorageClient(http, 'project-1');

    expect((await client.getPolicies()).data).toHaveLength(1);
    expect(calls[0].path).toBe('/projects/project-1/storage/policies');

    const set = await client.setBucketPolicy('avatars', { mode: 'authenticated-read', pathPrefix: 'private/' });
    expect(set.data?.mode).toBe('authenticated-read');
    expect(calls[1]).toMatchObject({ method: 'PUT', path: `${BASE}/policy` });
    expect(JSON.parse(calls[1].body as string)).toEqual({ mode: 'authenticated-read', pathPrefix: 'private/' });

    expect((await client.removeBucketPolicy('avatars', 'private/')).data).toEqual({ removed: 1 });
    expect(calls[2]).toMatchObject({ method: 'DELETE', path: `${BASE}/policy?pathPrefix=private%2F` });
  });
});

describe('upload contentType', () => {
  const sentFile = (calls: Call[]) => (calls[0].body as FormData).get('file') as File;

  it('puts an explicit contentType on a Blob that carries a different type', async () => {
    const { http, calls } = fakeHttp(() => ({ data: { name: 'p.jpg' }, response: { headers: new Headers() } }));
    const api = new StorageBucketApi(http, 'project-1', 'avatars');
    await api.upload('u/p.jpg', new Blob(['x'], { type: 'application/octet-stream' }), { contentType: 'image/jpeg' });
    expect(sentFile(calls).type).toBe('image/jpeg');
  });

  it('keeps the Blob\'s own type when no contentType is given', async () => {
    const { http, calls } = fakeHttp(() => ({ data: { name: 'p.png' }, response: { headers: new Headers() } }));
    const api = new StorageBucketApi(http, 'project-1', 'avatars');
    await api.upload('u/p.png', new Blob(['x'], { type: 'image/png' }));
    expect(sentFile(calls).type).toBe('image/png');
  });

  it('uses contentType for raw bytes, and octet-stream when there is none', async () => {
    const { http, calls } = fakeHttp(() => ({ data: { name: 'a' }, response: { headers: new Headers() } }));
    const api = new StorageBucketApi(http, 'project-1', 'avatars');
    await api.upload('a.bin', new Uint8Array([1, 2]), { contentType: 'application/pdf' });
    await api.upload('b.bin', new Uint8Array([1, 2]));
    expect(sentFile(calls).type).toBe('application/pdf');
    expect(((calls[1].body as FormData).get('file') as File).type).toBe('application/octet-stream');
  });
});

describe('createSignedUrl lifetime', () => {
  const expiryOf = (path: string) => new URL(`https://x${path}`).searchParams.get('expiry');

  it('takes the lifetime as a number of seconds', async () => {
    const { http, calls } = fakeHttp(() => ({ url: 'u', expiresIn: 600 }));
    await new StorageBucketApi(http, 'project-1', 'avatars').createSignedUrl('a.txt', 600);
    expect(expiryOf(calls[0].path)).toBe('600');
  });

  it('still takes { expiresIn }', async () => {
    const { http, calls } = fakeHttp(() => ({ url: 'u', expiresIn: 60 }));
    await new StorageBucketApi(http, 'project-1', 'avatars').createSignedUrl('a.txt', { expiresIn: 60 });
    expect(expiryOf(calls[0].path)).toBe('60');
  });

  it('defaults to an hour', async () => {
    const { http, calls } = fakeHttp(() => ({ url: 'u', expiresIn: 3600 }));
    await new StorageBucketApi(http, 'project-1', 'avatars').createSignedUrl('a.txt');
    expect(expiryOf(calls[0].path)).toBe('3600');
  });
});

describe('StorageBucketApi signed uploads (#261)', () => {
  it('createSignedUploadUrl asks the storage API and returns the absolute URL and token', async () => {
    const { http, calls } = fakeHttp(() => ({ url: '/object/upload/sign/avatars/me/a.png?token=t0k' }));
    const bucket = new StorageBucketApi(http, 'project-1', 'avatars');
    const r = await bucket.createSignedUploadUrl('me/a.png', { upsert: true });
    expect(calls[0]).toMatchObject({
      path: '/storage/v1/object/upload/sign/avatars/me/a.png',
      method: 'POST',
      headers: { 'x-upsert': 'true' },
    });
    expect(r.data).toEqual({
      signedUrl: 'https://api.example.com/api/storage/v1/object/upload/sign/avatars/me/a.png?token=t0k',
      token: 't0k',
      path: 'me/a.png',
    });
  });
});

describe('getPublicUrl with a service or secret key', () => {
  for (const key of ['bf_service_abc', 'bf_secret_abc']) {
    it(`refuses to write ${key.slice(0, 10)} into a link`, () => {
      const http = { getBaseUrl: () => 'https://api.example.com/api', getApiKey: () => key } as never;
      const b = new StorageBucketApi(http, 'project-1', 'avatars');
      expect(() => b.getPublicUrl('a.png')).toThrow(/anon key/);
      expect(() => b.getPublicUrl('a.png', { transform: { width: 10 } })).toThrow(/anon key/);
    });
  }
});

describe('getPublicUrl with a cdnUrl', () => {
  const http = { getBaseUrl: () => 'https://api.example.com/api', getApiKey: () => 'anon-key' } as never;
  it('uses the CDN host for download and render links, and ignores a trailing slash', () => {
    const b = new StorageBucketApi(http, 'project-1', 'avatars', 'https://cdn.example.com/');
    expect(b.getPublicUrl('a b.png')).toBe(
      'https://cdn.example.com/api/projects/project-1/storage/buckets/avatars/objects/download?path=a%20b.png&apikey=anon-key',
    );
    expect(b.getPublicUrl('a.png', { transform: { width: 100 } })).toContain('https://cdn.example.com/api/projects/project-1/storage/buckets/avatars/objects/render?path=a.png&width=100');
  });
  it('keeps the API host when no cdnUrl is given', () => {
    expect(new StorageBucketApi(http, 'project-1', 'avatars').getPublicUrl('a.png')).toContain('https://api.example.com/api/projects/');
  });
});
