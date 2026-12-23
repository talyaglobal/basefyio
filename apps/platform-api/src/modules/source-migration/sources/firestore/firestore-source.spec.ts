import { createPublicKey, generateKeyPairSync, verify } from 'crypto';
import { SafeDialer } from '../../net/safe-dial';
import { SourceError } from '../../source';
import { FirestoreClient, MigrationCancelledError, READ_METHODS } from './firestore-client';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { createPinnedFetch, responseBytes } from '../../../flows/pinned-fetch';
import {
  baseCollectionName,
  collectionNames,
  isUnitPattern,
  unitOfCollectionPath,
} from './firestore-naming';
import {
  FIRESTORE_FIXED_HOSTS,
  FirestoreSource,
  MAX_SAMPLE_SIZE,
  MAX_UNIT_PATH,
  MAX_UNITS,
  fixedHostFetch,
  inferFields,
  mapDocument,
  uuidV5,
  type FirestoreSession,
} from './firestore-source';
import { fromFirestoreFields, type MappingIssue } from './firestore-values';
import { FIRESTORE_SCOPE, GOOGLE_TOKEN_URL, GoogleTokenProvider, signServiceAccountJwt } from './google-token';
import { parseServiceAccount, serializeServiceAccount, ServiceAccountError } from './service-account';
import { fv, startFakeFirestore, testServiceAccount, transportTo, type FakeFirestore } from './fake-firestore.testing-spec';

const P = 'demo-project-1';
const SA = testServiceAccount(P);
const noSleep = async () => undefined;

describe('Firestore value mapping', () => {
  it('maps every Firestore type to plain JSON', () => {
    const issues: MappingIssue[] = [];
    const out = fromFirestoreFields(
      {
        s: fv.s('Batuhan'),
        i: fv.i(42),
        big: fv.i('9007199254740993'),
        d: fv.d(1.5),
        dn: fv.d('NaN'),
        b: fv.b(true),
        n: fv.n(),
        t: fv.t('2024-01-02T03:04:05.123456789Z'),
        g: fv.g(41.01, 28.97),
        r: fv.r(P, 'users/u1'),
        bytes: fv.bytes('aGVsbG8='),
        a: fv.a(fv.i(1), fv.s('x'), { futureValue: 1 }),
        m: fv.m({ city: fv.s('Istanbul'), deep: fv.m({ z: fv.b(false) }) }),
        weird: { vectorValueX: { values: [] } },
      },
      '',
      issues,
    );
    expect(out).toEqual({
      s: 'Batuhan',
      i: 42,
      big: '9007199254740993',
      d: 1.5,
      dn: 'NaN',
      b: true,
      n: null,
      t: '2024-01-02T03:04:05.123456789Z',
      g: { lat: 41.01, lng: 28.97 },
      r: 'users/u1',
      bytes: 'aGVsbG8=',
      a: [1, 'x', null],
      m: { city: 'Istanbul', deep: { z: false } },
    });
    expect(issues).toEqual([
      { kind: 'integer', path: 'big' },
      { kind: 'double', path: 'dn' },
      { kind: 'unknown-type', path: 'a[2]', type: 'futureValue' },
      { kind: 'unknown-type', path: 'weird', type: 'vectorValueX' },
    ]);
  });

  it('keeps fields named __proto__, constructor and prototype as ordinary fields', () => {
    const fields = JSON.parse('{"__proto__":{"stringValue":"p"},"constructor":{"stringValue":"c"},"prototype":{"mapValue":{"fields":{"__proto__":{"integerValue":"1"}}}}}');
    const out = fromFirestoreFields(fields, '', []);
    expect(Object.keys(out).sort()).toEqual(['__proto__', 'constructor', 'prototype']);
    expect(JSON.parse(JSON.stringify(out))).toEqual(JSON.parse('{"__proto__":"p","constructor":"c","prototype":{"__proto__":1}}'));
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as any).p).toBeUndefined();
    const doc = mapDocument(P, { name: `projects/${P}/databases/(default)/documents/x/1`, fields });
    expect(JSON.stringify(doc.record.data)).toContain('"__proto__":"p"');
  });

  it('keeps the document id and parent, with a stable uuid per path', () => {
    const doc = { name: `projects/${P}/databases/(default)/documents/users/u1/posts/p1`, fields: { title: fv.s('Hi') }, createTime: '2024-01-01T00:00:00Z' };
    const a = mapDocument(P, doc);
    expect(a.record.data).toEqual({ title: 'Hi', _firestoreId: 'p1', _parent: 'users/u1' });
    expect(a.record.sourceId).toBe('users/u1/posts/p1');
    expect(a.record.createdAt).toBe('2024-01-01T00:00:00Z');
    expect(mapDocument(P, doc).record.id).toBe(a.record.id);
    expect(mapDocument('other-project', doc).record.id).not.toBe(a.record.id);
    expect(a.record.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const own = mapDocument(P, { name: `projects/${P}/databases/(default)/documents/users/u2`, fields: { _firestoreId: fv.s('mine') } });
    expect(own.record.data._firestoreId).toBe('u2');
    expect(own.issues).toEqual([{ kind: 'reserved-field', path: '_firestoreId' }]);
  });

  it('uuidV5 matches the RFC 4122 test vector', () => {
    // DNS namespace, "www.example.com" → 2ed6657d-e927-568b-95e1-2665a8aea6a2
    expect(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });
});

describe('collection naming', () => {
  it('names subcollections parent_sub, sanitizes, and resolves collisions', () => {
    expect(baseCollectionName('users')).toBe('users');
    expect(baseCollectionName('users/{}/posts')).toBe('users_posts');
    expect(baseCollectionName('users/{}/posts/{}/comments')).toBe('users_posts_comments');
    expect(baseCollectionName('user-posts')).toBe('user_posts');
    expect(baseCollectionName('2024')).toBe('_2024');
    const long = baseCollectionName(`${'a'.repeat(40)}/{}/${'b'.repeat(40)}`);
    expect(long).toHaveLength(63);
    expect(long).toMatch(/_[0-9a-f]{8}$/);
    const names = collectionNames(['user_posts', 'user-posts', 'users/{}/posts', 'users_posts', 'Users_Posts']);
    expect(names.get('user-posts')).toBe('user_posts');
    expect(names.get('user_posts')).toBe('user_posts_2');
    expect(new Set([...names.values()].map((n) => n.toLowerCase())).size).toBe(5);
    expect(unitOfCollectionPath('users/u1/posts')).toBe('users/{}/posts');
  });

  it('accepts only collection path patterns', () => {
    expect(isUnitPattern('users')).toBe(true);
    expect(isUnitPattern('users/{}/posts')).toBe(true);
    for (const bad of ['', 'users/u1/posts', 'users/{}', '../x', 'a/{}/b/{}/c/{}/d/{}/e', '__x__', 'a\nb', 7]) {
      expect(isUnitPattern(bad)).toBe(false);
    }
  });
});

describe('service account file', () => {
  it('keeps project_id, client_email and private_key only, and ignores every URL', () => {
    const creds = parseServiceAccount(JSON.stringify(SA.json));
    expect(creds).toEqual({ projectId: P, clientEmail: SA.json.client_email, privateKey: expect.stringContaining('BEGIN PRIVATE KEY') });
    const sealed = serializeServiceAccount(creds);
    expect(Object.keys(JSON.parse(sealed)).sort()).toEqual(['client_email', 'private_key', 'project_id', 'type']);
    expect(sealed).not.toMatch(/169\.254|127\.0\.0\.1|evil|10\.0\.0\.1|localhost/);
  });

  it('refuses files that are not service-account keys, naming the field and never its value', () => {
    const bad = (patch: Record<string, unknown>) => () => parseServiceAccount({ ...SA.json, ...patch });
    expect(bad({ project_id: '../../x' })).toThrow('project_id');
    expect(bad({ client_email: 'not-an-email' })).toThrow('client_email');
    expect(bad({ private_key: 'nope' })).toThrow('private_key');
    expect(bad({ type: 'authorized_user' })).toThrow(ServiceAccountError);
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(bad({ private_key: ec })).toThrow('private_key');
    expect(() => parseServiceAccount('{not json')).toThrow(ServiceAccountError);
    expect(() => parseServiceAccount('x'.repeat(20_000))).toThrow(ServiceAccountError);
    try {
      parseServiceAccount({ ...SA.json, project_id: 'SECRET_VALUE' });
    } catch (err: any) {
      expect(err.message).not.toContain('SECRET_VALUE');
    }
  });
});

describe('JWT for the token exchange', () => {
  it('is RS256, verifies with the public key, and asks the fixed token host for the datastore scope', () => {
    const creds = parseServiceAccount(SA.json);
    const jwt = signServiceAccountJwt(creds, FIRESTORE_SCOPE, 1_700_000_000);
    const [h, c, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual({
      iss: SA.json.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });
    expect(verify('sha256', Buffer.from(`${h}.${c}`), createPublicKey(SA.publicKeyPem), Buffer.from(s, 'base64url'))).toBe(true);
    const other = testServiceAccount(P);
    expect(verify('sha256', Buffer.from(`${h}.${c}`), createPublicKey(other.publicKeyPem), Buffer.from(s, 'base64url'))).toBe(false);
  });

  it('renews the token before it ends and passes no Google text on', async () => {
    let now = 1000;
    let n = 0;
    const f = jest.fn(async () => new Response(JSON.stringify({ access_token: `tok${++n}`, expires_in: 3600 }), { status: 200 }));
    const p = new GoogleTokenProvider(parseServiceAccount(SA.json), f as any, () => now);
    expect(await p.get()).toBe('tok1');
    now += 3000;
    expect(await p.get()).toBe('tok1');
    now += 400;
    expect(await p.get()).toBe('tok2');
    expect((f.mock.calls[0] as any[])[0]).toBe(GOOGLE_TOKEN_URL);

    const refused = new GoogleTokenProvider(parseServiceAccount(SA.json), (async () =>
      new Response('{"error":"invalid_grant","error_description":"account migrator@x disabled"}', { status: 400 })) as any);
    const err: any = await refused.get().catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('auth_failed');
    expect(err.message).not.toMatch(/invalid_grant|disabled/);
  });
});

describe('fixed hosts', () => {
  it('lets only the two Google hosts through, over https on the default port', async () => {
    expect([...FIRESTORE_FIXED_HOSTS].sort()).toEqual(['firestore.googleapis.com', 'oauth2.googleapis.com']);
    const inner = jest.fn(async () => new Response('{}'));
    const f = fixedHostFetch(inner as any);
    await f('https://firestore.googleapis.com/v1/x');
    await f('https://oauth2.googleapis.com/token');
    for (const url of [
      'http://firestore.googleapis.com/v1/x',
      'https://firestore.googleapis.com:8443/v1/x',
      'https://evil.example.com/',
      'https://user:pw@firestore.googleapis.com/',
      'https://169.254.169.254/latest/meta-data/',
      'https://firestore.googleapis.com.evil.com/',
    ]) {
      await expect(f(url)).rejects.toBeInstanceOf(SourceError);
    }
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it('goes through the migration dialer in production: a Google host that resolves privately is refused', async () => {
    const dialer = new SafeDialer({ resolve: async () => [{ address: '10.0.0.5', family: 4 }], denyCidrs: '' });
    const spy = jest.spyOn(dialer, 'fetch');
    await expect(new FirestoreSource().open(parseServiceAccount(SA.json), dialer)).rejects.toMatchObject({ code: 'unreachable' });
    expect(spy).toHaveBeenCalledWith({ maxResponseBytes: 8 * 1024 * 1024, timeoutMs: 30_000 });
    // A page of one document gets the larger cap (REST JSON is bigger than Firestore's 1 MiB document limit).
    expect(spy).toHaveBeenCalledWith({ maxResponseBytes: 32 * 1024 * 1024, timeoutMs: 30_000 });
  });
});

describe('FirestoreClient', () => {
  const tokens = () => ({ get: jest.fn(async () => 'tok'), invalidate: jest.fn() });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  it('retries 429 and 5xx with backoff, honouring Retry-After', async () => {
    const answers = [
      new Response('{}', { status: 503 }),
      new Response('{}', { status: 429, headers: { 'retry-after': '2' } }),
      ok({ collectionIds: ['a'] }),
    ];
    const sleeps: number[] = [];
    const c = new FirestoreClient((async () => answers.shift()!) as any, tokens(), P, {
      baseDelayMs: 100,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(await c.listCollectionIds()).toEqual(['a']);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[0]).toBeGreaterThanOrEqual(75);
    expect(sleeps[0]).toBeLessThanOrEqual(125);
    expect(sleeps[1]).toBeGreaterThanOrEqual(1500);
  });

  it('renews the token once on 401, and reports 403 without server text', async () => {
    const t = tokens();
    const answers = [new Response('{}', { status: 401 }), ok({ collectionIds: [] })];
    await new FirestoreClient((async () => answers.shift()!) as any, t, P, { sleep: noSleep }).listCollectionIds();
    expect(t.invalidate).toHaveBeenCalledTimes(1);

    const denied = new FirestoreClient((async () => new Response('{"error":{"message":"secret detail"}}', { status: 403 })) as any, tokens(), P, { sleep: noSleep });
    const err: any = await denied.listCollectionIds().catch((e) => e);
    expect(err.code).toBe('auth_failed');
    expect(err.message).not.toContain('secret detail');
  });

  it('never follows a redirect', async () => {
    const f = jest.fn(async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }));
    const err: any = await new FirestoreClient(f as any, tokens(), P, { sleep: noSleep }).listCollectionIds().catch((e) => e);
    expect(err.code).toBe('not_allowed');
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as any[])[1].redirect).toBe('manual');
  });

  it('stops at cancellation, also between retries', async () => {
    let cancelled = false;
    const c = new FirestoreClient((async () => new Response('{}', { status: 503 })) as any, tokens(), P, {
      isCancelled: () => cancelled,
      sleep: async () => {
        cancelled = true;
      },
    });
    await expect(c.listCollectionIds()).rejects.toBeInstanceOf(MigrationCancelledError);
  });

  it('halves the page when an answer is over the response cap', async () => {
    const sizes: number[] = [];
    const f = jest.fn(async (_url: string, init: any) => {
      const limit = JSON.parse(init.body).structuredQuery.limit;
      sizes.push(limit);
      if (limit > 25) throw new Error('maxContentLength size of 33554432 exceeded');
      return ok([{ document: { name: `projects/${P}/databases/(default)/documents/a/1` } }]);
    });
    const page = await new FirestoreClient(f as any, tokens(), P, { sleep: noSleep }).queryPage(undefined, 'a', { pageSize: 100 });
    expect(sizes).toEqual([100, 50, 25]);
    expect(page.pageSize).toBe(25);
  });

  it('reads a page of one with the single-document cap, and names a document over even that instead of failing', async () => {
    const doc = (id: string, fields?: unknown) => ({ document: { name: `projects/${P}/databases/(default)/documents/a/${id}`, ...(fields ? { fields } : {}) } });
    const small = jest.fn(async (_url: string, init: any) => {
      const q = JSON.parse(init.body).structuredQuery;
      if (q.select) return ok([doc('big')]);
      throw new Error('maxContentLength size of 8388608 exceeded');
    });
    let largeFits = true;
    const large = jest.fn(async (_url: string, init: any) => {
      expect(JSON.parse(init.body).structuredQuery.limit).toBe(1);
      if (largeFits) return ok([doc('big', { x: { stringValue: 'y' } })]);
      throw new Error('maxContentLength size of 33554432 exceeded');
    });
    const c = new FirestoreClient(small as any, tokens(), P, { sleep: noSleep, largeFetch: large as any });
    const fits = await c.queryPage(undefined, 'a', { pageSize: 4 });
    expect(fits).toMatchObject({ pageSize: 1, documents: [{ fields: { x: { stringValue: 'y' } } }] });
    expect(fits.oversized).toBeUndefined();

    largeFits = false;
    const over = await c.queryPage(undefined, 'a', { pageSize: 4 });
    expect(over).toEqual({ documents: [], pageSize: 1, oversized: [`projects/${P}/databases/(default)/documents/a/big`] });
    // The name was read with a names-only query on the normal cap.
    const last = small.mock.calls[small.mock.calls.length - 1] as any[];
    expect(JSON.parse(last[1].body).structuredQuery).toMatchObject({ limit: 1, select: { fields: [{ fieldPath: '__name__' }] } });
    for (const call of [...small.mock.calls, ...large.mock.calls] as any[][]) {
      expect(new URL(call[0]).searchParams.get('prettyPrint')).toBe('false');
    }
  });

  it('keeps the smaller page size for later pages of the same collection', async () => {
    const sizes: number[] = [];
    const f = jest.fn(async (_url: string, init: any) => {
      const limit = JSON.parse(init.body).structuredQuery.limit;
      sizes.push(limit);
      if (limit > 25) throw new Error('maxContentLength size of 33554432 exceeded');
      return ok([{ document: { name: `projects/${P}/databases/(default)/documents/a/1` } }]);
    });
    const c = new FirestoreClient(f as any, tokens(), P, { sleep: noSleep });
    await c.queryPage(undefined, 'a', { pageSize: 100 });
    sizes.length = 0;
    const next = await c.queryPage(undefined, 'a', { pageSize: 100, startAfterName: 'x' });
    expect(sizes).toEqual([25]);
    expect(next.pageSize).toBe(25);
  });

  it('lists document names only (field mask), halving a page that is too large and keeping it smaller', async () => {
    const urls: URL[] = [];
    const f = jest.fn(async (url: string) => {
      const u = new URL(url);
      urls.push(u);
      if (Number(u.searchParams.get('pageSize')) > 10) throw new Error('maxContentLength size of 33554432 exceeded');
      return ok({ documents: [{ name: `projects/${P}/databases/(default)/documents/a/1` }], nextPageToken: 'n' });
    });
    const c = new FirestoreClient(f as any, tokens(), P, { sleep: noSleep });
    const page = await c.listDocumentNames(undefined, 'a', undefined, 40);
    expect(page.names).toHaveLength(1);
    expect(urls.map((u) => u.searchParams.get('pageSize'))).toEqual(['40', '20', '10']);
    expect(urls.every((u) => u.searchParams.get('mask.fieldPaths') === '__name__' && u.searchParams.get('showMissing') === 'true')).toBe(true);
    urls.length = 0;
    await c.listDocumentNames(undefined, 'a', 'n', 40);
    expect(urls.map((u) => [u.searchParams.get('pageSize'), u.searchParams.get('pageToken')])).toEqual([['10', 'n']]);
  });

  it('aborts a request in flight when the run is cancelled', async () => {
    let cancelled = false;
    let aborted = false;
    const f = jest.fn(
      (_url: string, init: any) =>
        new Promise<Response>((_, reject) => {
          init.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    const c = new FirestoreClient(f as any, tokens(), P, { isCancelled: () => cancelled, sleep: noSleep });
    setTimeout(() => (cancelled = true), 50);
    const started = Date.now();
    await expect(c.listCollectionIds()).rejects.toBeInstanceOf(MigrationCancelledError);
    expect(aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('gives up a silent request at its deadline and retries it', async () => {
    let calls = 0;
    const f = jest.fn(
      (_url: string, init: any) =>
        new Promise<Response>((resolve, reject) => {
          calls++;
          if (calls === 3) return resolve(ok({ collectionIds: ['a'] }));
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const c = new FirestoreClient(f as any, tokens(), P, { sleep: noSleep, requestDeadlineMs: 30 });
    expect(await c.listCollectionIds()).toEqual(['a']);
    expect(calls).toBe(3);
    const never = new FirestoreClient(((_u: string, init: any) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x'))))) as any, tokens(), P, {
      sleep: noSleep,
      requestDeadlineMs: 20,
      maxAttempts: 2,
    });
    await expect(never.listCollectionIds()).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('cuts a backoff wait short on cancel', async () => {
    let cancelled = false;
    const c = new FirestoreClient((async () => new Response('{}', { status: 503, headers: { 'retry-after': '60' } })) as any, tokens(), P, {
      isCancelled: () => cancelled,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    setTimeout(() => (cancelled = true), 50);
    const started = Date.now();
    await expect(c.listCollectionIds()).rejects.toBeInstanceOf(MigrationCancelledError);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('only knows read methods', () => {
    expect([...READ_METHODS].sort()).toEqual([':listCollectionIds', ':runAggregationQuery', ':runQuery', 'GET']);
  });
});

describe('FirestoreSession against a local fake Firestore', () => {
  let fake: FakeFirestore;
  let session: FirestoreSession;
  let transport: ReturnType<typeof transportTo>;

  const docs: Record<string, any> = {
    'users/u1': { fields: { name: fv.s('Batuhan'), company: fv.s('technoplatz'), age: fv.i(30), friend: fv.r(P, 'users/u2') } },
    'users/u2': { fields: { name: fv.s('Ada'), company: fv.s('technoplatz'), tags: fv.a(fv.s('x')) } },
    'users/u3': { fields: { name: fv.s('Linus'), blob: fv.s('x'.repeat(1024 * 1024 + 1)) } },
    'users/u1/posts/p1': { fields: { title: fv.s('Hello') } },
    'users/u1/posts/p2': { fields: { title: fv.s('Again') } },
    'users/u2/posts/p3': { fields: { title: fv.s('Third') } },
    // A parent that does not exist ("missing"): its subcollection is still copied.
    'users/ghost/posts/p4': { fields: { title: fv.s('Orphan') } },
    'orders/o1': { fields: { total: fv.d(9.5), at: fv.t('2024-03-01T12:00:00Z') } },
  };

  beforeAll(async () => {
    fake = await startFakeFirestore({ docs, publicKeyPem: SA.publicKeyPem });
    transport = transportTo(fake);
    session = await new FirestoreSource().open(parseServiceAccount(JSON.stringify(SA.json)), new SafeDialer(), {
      transport: transport.fetch,
      sleep: noSleep,
    });
  });
  afterAll(async () => {
    await fake.close();
  });

  it('signed the token request with the uploaded key and never used the file\'s token_uri', () => {
    expect(fake.assertions[0].signatureValid).toBe(true);
    expect(fake.assertions[0].claims.aud).toBe('https://oauth2.googleapis.com/token');
    expect(transport.urls.every((u) => /^https:\/\/(firestore|oauth2)\.googleapis\.com\//.test(u))).toBe(true);
    expect(transport.urls.some((u) => u.includes('evil'))).toBe(false);
  });

  it('lists collections and subcollections with counts', async () => {
    const cat = await session.introspect({ sampleSize: 10 });
    expect(cat.units.map((u) => [u.name, u.kind, u.estimatedRows])).toEqual([
      ['orders', 'collection', 1],
      ['users', 'collection', 3],
      ['users/{}/posts', 'subcollection', expect.any(Number)],
    ]);
    expect(cat.notMigrated[0].kind).toBe('security rules');
  });

  it('proposes one collection per Firestore collection, with fields and what will not map', async () => {
    const p = await session.propose({ sampleSize: 10 });
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
    expect(p.units.map((u) => [u.source, u.target, u.as])).toEqual([
      ['orders', 'orders', 'collection'],
      ['users', 'users', 'collection'],
      ['users/{}/posts', 'users_posts', 'collection'],
    ]);
    expect(p.units[2].parent).toEqual({ unit: 'users', path: '_parent' });
    const users = p.units[1].fields;
    expect(users.find((f) => f.path === 'name')).toMatchObject({ types: ['string'], presence: 1 });
    expect(users.find((f) => f.path === 'friend')).toMatchObject({ types: ['reference'], references: 'users' });
    expect(users.find((f) => f.path === 'tags[]')).toMatchObject({ types: ['string'] });
    expect(p.notMigrated.map((e) => e.kind)).toEqual(['security rules', 'document']);
    expect(p.notMigrated[1]).toMatchObject({ name: 'users', count: 1 });
    expect(p.estimate.rows).toBeGreaterThanOrEqual(4);
    expect(p.notes?.join(' ')).toMatch(/Realtime is switched on/);
  });

  it('reads a root collection page by page in name order', async () => {
    const seen: string[] = [];
    for await (const page of session.documents('users', { pageSize: 2 })) seen.push(...page.documents.map((d) => d.name.split('/').pop()!));
    expect(seen).toEqual(['u1', 'u2', 'u3']);
  });

  it('reads a subcollection under every parent, missing parents included, with a count per parent', async () => {
    const seen: string[] = [];
    const counts: Array<[string, number | null]> = [];
    for await (const page of session.documents('users/{}/posts', { pageSize: 1 })) {
      seen.push(...page.documents.map((d) => d.name.split('/documents/')[1]));
      if (page.parentCount) counts.push([page.parentCount.parent, page.parentCount.count]);
    }
    expect(seen).toEqual(['users/ghost/posts/p4', 'users/u1/posts/p1', 'users/u1/posts/p2', 'users/u2/posts/p3']);
    expect(counts).toEqual([
      ['users/ghost', 1],
      ['users/u1', 2],
      ['users/u2', 1],
    ]);
  });

  it('called read methods only', () => {
    for (const r of fake.requests) {
      if (r.path === '/token') continue;
      expect(r.method === 'GET' || /:(listCollectionIds|runQuery|runAggregationQuery)\?/.test(r.path)).toBe(true);
        // Compact JSON on every request (Google pretty-prints by default).
        expect(new URL(`http://x${r.path}`).searchParams.get('prettyPrint')).toBe('false');
    }
  });

  it('keeps the contract form: rows() yields records with the migration fields and a cursor', async () => {
    const batches = [];
    for await (const b of session.rows('orders')) batches.push(b);
    expect(batches).toHaveLength(1);
    expect(batches[0].records).toEqual([{ total: 9.5, at: '2024-03-01T12:00:00Z', _firestoreId: 'o1' }]);
    expect(batches[0].cursor).toBe(`projects/${P}/databases/(default)/documents/orders/o1`);
    expect(await session.count('orders')).toEqual({ count: 1, method: 'exact' });
  });

  it('exposes the key and the token to the redactor', () => {
    const s = session.secrets();
    expect(s[0]).toContain('PRIVATE KEY');
    expect(s[1]).toMatch(/^ya29\.fake-/);
  });
});

describe('the pinned fetch used for Google', () => {
  it('fails a request whose server goes silent, and honours an AbortSignal', async () => {
    const server = createServer(() => undefined); // never answers
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const pinned = createPinnedFetch(async () => ({ address: '127.0.0.1', family: 4 }), { timeoutMs: 100 });
    const started = Date.now();
    await expect(pinned(`http://127.0.0.1:${port}/x`)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3000);

    const slow = createPinnedFetch(async () => ({ address: '127.0.0.1', family: 4 }));
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await expect(slow(`http://127.0.0.1:${port}/y`, { signal: ac.signal })).rejects.toThrow();
    await expect(slow(`http://127.0.0.1:${port}/z`, { signal: ac.signal })).rejects.toThrow(/abort/i);
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe('the pinned fetch body', () => {
  it('passes the buffered bytes through without another copy', async () => {
    const buf = Buffer.from('{"a":1}');
    expect(responseBytes(buf)).toBe(buf);
    const ab = new ArrayBuffer(4);
    expect(responseBytes(ab).buffer).toBe(ab);
    const view = new DataView(ab, 1, 2);
    const u = responseBytes(view);
    expect([u.buffer === ab, u.byteOffset, u.byteLength]).toEqual([true, 1, 2]);

    const server = createServer((_req, res) => res.end(Buffer.from([0, 1, 2, 255])));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const res = await createPinnedFetch(async () => ({ address: '127.0.0.1', family: 4 }))(`http://127.0.0.1:${port}/`);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 1, 2, 255]);
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe('discovery stays bounded', () => {
  it('stops queueing at MAX_UNITS, keeps only a count and a few paths of the rest, and does not keep over-long paths', async () => {
    // 5 probed documents, each holding 60 subcollections of its own (300), plus one with an over-long id.
    const docs: Record<string, any> = {};
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 60; j++) docs[`r/d${i}/s${i}_${String(j).padStart(2, '0')}/x`] = { fields: {} };
    }
    const longId = 'L'.repeat(MAX_UNIT_PATH);
    docs[`r/d0/${longId}/x`] = { fields: {} };
    const fake = await startFakeFirestore({ docs, publicKeyPem: SA.publicKeyPem });
    try {
      const session = await new FirestoreSource().open(parseServiceAccount(SA.json), new SafeDialer(), { transport: transportTo(fake).fetch, sleep: noSleep });
      const cat = await session.introspect();
      expect(cat.units).toHaveLength(MAX_UNITS);
      const beyond = cat.notMigrated.find((e) => e.code === 'beyond-limit')!;
      // 301 children of r (300 + the long one); 199 fit next to r itself, the rest is only counted.
      expect(beyond.count).toBe(301 - (MAX_UNITS - 1));
      expect(beyond.ids!.length).toBeLessThanOrEqual(20);
      expect(beyond.ids!.every((p) => p.length <= MAX_UNIT_PATH)).toBe(true);
      expect(JSON.stringify(cat)).not.toContain(longId);
      expect(cat.units.every((u) => u.name.length <= MAX_UNIT_PATH)).toBe(true);
      await session.close();
    } finally {
      await fake.close();
    }
    // 300 collections over a real socket: several seconds on a busy machine.
  }, 30_000);
});

describe('sampling for the proposal', () => {
  const big = (n: number) => ({ fields: { blob: fv.s('x'.repeat(n)) } });

  it('stops sampling at the byte budget, keeps no documents, and still lists every collection', async () => {
    const docs: Record<string, any> = {};
    for (const c of ['a', 'b', 'c', 'd']) for (let i = 0; i < 5; i++) docs[`${c}/${c}${i}`] = big(100_000);
    docs['d/d0/sub/s1'] = { fields: { t: fv.s('x') } };
    const fake = await startFakeFirestore({ docs, publicKeyPem: SA.publicKeyPem });
    try {
      const session = await new FirestoreSource().open(parseServiceAccount(SA.json), new SafeDialer(), {
        transport: transportTo(fake).fetch,
        sleep: noSleep,
        sampleBudgetBytes: 700_000,
      });
      const p = await session.propose({ sampleSize: 1000 });
      expect(p.units.map((u) => u.source)).toEqual(['a', 'b', 'c', 'd', 'd/{}/sub']);
      // At most one document past the budget is read before it stops.
      expect(session.sampleBytesRead).toBeLessThanOrEqual(700_000 + 100_100);
      expect(p.sampled.a).toBe(5);
      expect(p.sampled.d).toBe(0);
      expect(p.units.find((u) => u.source === 'd')!.fields).toEqual([]);
      expect(p.notes!.join(' ')).toMatch(/Field samples stop after/);
      // A subcollection under a collection sampled by name only is still found.
      expect(p.units.some((u) => u.source === 'd/{}/sub')).toBe(true);
      // Only statistics are kept: no sampled document stays in memory.
      for (const sample of (session as any).samples.values()) {
        expect(sample.docs).toBeUndefined();
        expect(sample.stats).toBeNull();
        expect(sample.probes.length).toBeLessThanOrEqual(5);
      }
      const asked = fake.requests.filter((r) => /:runQuery\?/.test(r.path)).map((r) => r.body.structuredQuery.limit);
      expect(asked.length).toBeGreaterThan(0);
      expect(Math.max(...asked)).toBeLessThanOrEqual(MAX_SAMPLE_SIZE);
      await session.close();
      expect((session as any).samples.size).toBe(0);
    } finally {
      await fake.close();
    }
  });

  it('reports collections past the limit, subcollections too deep, and the ones under unsampled documents', async () => {
    const docs: Record<string, any> = { 'l1/a/l2/b/l3/c/l4/d/l5/e': { fields: { x: fv.s('deep') } } };
    for (let i = 0; i < MAX_UNITS + 3; i++) docs[`c${String(i).padStart(3, '0')}/d`] = { fields: {} };
    // More documents than are probed: a subcollection under the others would not be found, which is reported.
    for (let i = 0; i < 7; i++) docs[`c000/e${i}`] = { fields: {} };
    const fake = await startFakeFirestore({ docs, publicKeyPem: SA.publicKeyPem });
    try {
      const session = await new FirestoreSource().open(parseServiceAccount(SA.json), new SafeDialer(), { transport: transportTo(fake).fetch, sleep: noSleep });
      const cat = await session.introspect();
      expect(cat.units).toHaveLength(MAX_UNITS);
      const byCode = Object.fromEntries(cat.notMigrated.filter((e) => e.code).map((e) => [e.code, e]));
      expect(byCode['beyond-limit']).toMatchObject({ kind: 'collection', count: 4 });
      expect(byCode['beyond-limit'].ids).toEqual(expect.arrayContaining(['c200', 'c201', 'c202']));
      expect(byCode['unsampled-parents']).toMatchObject({ kind: 'subcollection', count: 0 });
      await session.close();

      const deepFake = await startFakeFirestore({ docs: { 'l1/a/l2/b/l3/c/l4/d/l5/e': { fields: {} } }, publicKeyPem: SA.publicKeyPem });
      const deep = await new FirestoreSource().open(parseServiceAccount(SA.json), new SafeDialer(), { transport: transportTo(deepFake).fetch, sleep: noSleep });
      const deepCat = await deep.introspect();
      await deepFake.close();
      expect(deepCat.notMigrated.find((e) => e.code === 'too-deep')).toMatchObject({ count: 1, ids: ['l1/{}/l2/{}/l3/{}/l4/{}/l5'] });
    } finally {
      await fake.close();
    }
  });
});

describe('inferFields', () => {
  it('stops at depth 8 and lists the most common paths first', () => {
    let v: any = fv.s('leaf');
    for (let i = 0; i < 10; i++) v = fv.m({ k: v });
    const fields = inferFields([{ name: 'x/1', fields: { deep: v, a: fv.s('1') } }, { name: 'x/2', fields: { a: fv.i(2) } }]);
    expect(fields[0]).toEqual({ path: 'a', types: ['integer', 'string'], presence: 1 });
    expect(Math.max(...fields.map((f) => f.path.split('.').length))).toBeLessThanOrEqual(7);
  });
});
