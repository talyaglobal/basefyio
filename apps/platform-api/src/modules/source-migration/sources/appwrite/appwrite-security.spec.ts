/**
 * Security and reading of the Appwrite source, through the real SafeDialer.fetch against a fake Appwrite served over
 * real HTTPS (fake-appwrite.testing-spec.ts): every request goes to a checked address, TLS is verified against the
 * endpoint's name (a self-signed server needs its CA or the explicit trust choice), a redirect is refused, answers are
 * capped, only GET is ever sent, and the API key travels in its header only, never in a URL or a message.
 */
import { Socket } from 'net';
import { SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { SOURCE_SENT_TOO_MUCH } from '../rest-collections/rest-http';
import { appwriteCredentialsFromInput } from './appwrite-credentials';
import { APPWRITE_ERROR_MESSAGES, AppwriteSession } from './appwrite-source';
import {
  attr,
  awCollection,
  awIndex,
  FAKE_KEY,
  FAKE_PROJECT,
  fakeAppwrite,
  loopbackDialer,
  parseQueries,
  serveHttps,
  testCertificate,
  type FakeAwOptions,
  type FakeHttpsServer,
  type TestCert,
} from './fake-appwrite.testing-spec';

const cert = testCertificate(['appwrite.example.com']);
const d = cert ? describe : describe.skip;

const AUTHORS = awCollection('authors', 'authors', [attr('name', 'string', { size: 100 })], [awIndex('by_name', 'unique', ['name'])]);
const POSTS = awCollection(
  'posts',
  'posts',
  [
    attr('title', 'string', { size: 200 }),
    attr('author', 'relationship', { relatedCollection: 'authors', relationType: 'oneToMany', side: 'child', onDelete: 'cascade', twoWay: true, twoWayKey: 'posts' }),
    attr('readers', 'relationship', { relatedCollection: 'authors', relationType: 'manyToMany', side: 'parent', onDelete: 'setNull' }),
  ],
  [],
  { $permissions: ['read("any")'] },
);
const authors = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ $id: `author${String(i).padStart(4, '0')}`, $createdAt: '2024-01-01T00:00:00.000+00:00', $updatedAt: '2024-01-02T00:00:00.000+00:00', name: `Author ${i}` }));
const DB = (over: Partial<FakeAwOptions> = {}, n = 3): FakeAwOptions => ({
  databases: [
    {
      id: 'main',
      name: 'main',
      collections: [
        { def: AUTHORS, documents: authors(n) },
        { def: POSTS, documents: [{ $id: 'post1', $createdAt: '2024-02-01T00:00:00.000+00:00', $updatedAt: '2024-02-01T00:00:00.000+00:00', title: 'Hi', author: 'author0000', readers: ['author0001', 'author0002'] }] },
      ],
    },
  ],
  ...over,
});

async function withServer<T>(opts: FakeAwOptions, fn: (server: FakeHttpsServer, c: TestCert) => Promise<T>): Promise<T> {
  const server = await serveHttps(cert!, fakeAppwrite(opts));
  try {
    return await fn(server, cert!);
  } finally {
    await server.close();
  }
}

const creds = (port: number, over: Record<string, unknown> = {}) =>
  appwriteCredentialsFromInput({ endpoint: `https://appwrite.example.com:${port}/v1`, projectId: FAKE_PROJECT, apiKey: FAKE_KEY, caCertificate: cert!.cert, ...over });

async function all(session: AppwriteSession, table: string) {
  const out: Array<Record<string, unknown>> = [];
  for await (const p of session.pages(table)) out.push(...p);
  return out;
}

describe('the source is only reached at checked public addresses', () => {
  let connectSpy: jest.SpyInstance;
  beforeEach(() => {
    connectSpy = jest.spyOn(Socket.prototype, 'connect');
  });
  afterEach(() => connectSpy.mockRestore());

  it.each([['10.1.2.3'], ['127.0.0.1'], ['::1'], ['169.254.169.254'], ['fd00:ec2::254'], ['203.0.113.9']])(
    'refuses a name answering with %s, before any socket is opened',
    async (address) => {
      const dialer = new SafeDialer({ denyCidrs: '203.0.113.0/24', warn: () => undefined, resolve: async () => [{ address, family: address.includes(':') ? 6 : 4 }] });
      const err = await AppwriteSession.open(appwriteCredentialsFromInput({ endpoint: 'https://appwrite.example.com/v1', projectId: 'p1', apiKey: FAKE_KEY }), dialer).catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it.each([['localhost'], ['10.0.0.8'], ['metadata.google.internal'], ['appwrite'], ['appwrite.svc.cluster.local']])('refuses the host %s typed directly, without a lookup', async (host) => {
    const calls: string[] = [];
    const resolve = async (h: string) => (calls.push(h), []);
    const dialer = new SafeDialer({ denyCidrs: '', warn: () => undefined, publicDns: { resolve, resolveSrv: async () => [], resolveTxt: async () => [] } });
    const err = await AppwriteSession.open(appwriteCredentialsFromInput({ endpoint: `https://${host}:8443/v1`, projectId: 'p1', apiKey: FAKE_KEY }), dialer).catch((e) => e);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect(calls).toEqual([]);
    expect(connectSpy).not.toHaveBeenCalled();
  });
});

d('over HTTPS, through the safe dialer', () => {
  it('sends GET only, the project and key in headers, never in a URL; every request is checked', async () => {
    await withServer(DB(), async (server) => {
      const dialer = loopbackDialer();
      const session = await AppwriteSession.open(creds(server.port), dialer);
      const summary = await session.summary();
      expect(summary).toMatchObject({ version: 'Appwrite 1.6.1', database: 'main', counts: { units: 2, rows: 4 }, canWrite: true });
      const tables = await session.tables();
      expect(tables.map((t) => [t.name, t.rows, t.references, t.uniques])).toEqual([
        ['authors', 3, [], 1],
        ['posts', 1, ['public.authors'], 0],
      ]);
      await all(session, 'authors');
      await session.close();
      expect(server.requests.every((r) => r.method === 'GET')).toBe(true);
      expect(session.requests.every((r) => r.method === 'GET')).toBe(true);
      expect(dialer.checks).toBe(server.requests.length);
      for (const r of server.requests.filter((x) => x.path !== '/v1/health/version')) {
        expect(r.headers['x-appwrite-project']).toBe(FAKE_PROJECT);
        expect(r.headers['x-appwrite-key']).toBe(FAKE_KEY);
      }
      for (const r of server.requests) expect(r.path + r.query.toString()).not.toContain(FAKE_KEY);
      // The public version route gets no key at all.
      const version = server.requests.find((r) => r.path === '/v1/health/version')!;
      expect(version.headers['x-appwrite-key']).toBeUndefined();
    });
  });

  it('the database list comes from the GET at connect, through the dialer; no extra request; none with a database ID', async () => {
    const two = DB({ databases: [...DB().databases, { id: 'blog', name: 'Blog posts', collections: [] }] });
    await withServer(two, async (server) => {
      const dialer = loopbackDialer();
      const session = await AppwriteSession.open(creds(server.port), dialer);
      const before = server.requests.length;
      expect(session.listedDatabases()).toEqual([
        { name: 'main', label: 'main', bytes: null },
        { name: 'blog', label: 'Blog posts', bytes: null },
      ]);
      expect(server.requests.length).toBe(before);
      expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /v1/health/version', 'GET /v1/databases']);
      expect(dialer.checks).toBe(server.requests.length);
      await session.close();

      const one = await AppwriteSession.open(creds(server.port, { databaseId: 'blog' }), loopbackDialer());
      expect(one.listedDatabases()).toBeNull();
      await one.close();
    });
  });

  it('pages with cursorAfter: every document once, in order, at any page size', async () => {
    await withServer(DB({}, 23), async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer(), { pageSize: 5 });
      const docs = await all(session, 'authors');
      expect(docs.map((x) => x.$id)).toEqual(authors(23).map((x) => x.$id));
      const reads = server.requests.filter((r) => r.path.endsWith('/collections/authors/documents')).map((r) => parseQueries(r.query).list);
      // One sample read for the size, then five pages; JSON queries on 1.5 and newer.
      expect(reads.slice(1).map((l) => l.map((q) => `${q.method}:${q.values[0]}`))).toEqual([
        ['limit:5'],
        ['limit:5', 'cursorAfter:author0004'],
        ['limit:5', 'cursorAfter:author0009'],
        ['limit:5', 'cursorAfter:author0014'],
        ['limit:5', 'cursorAfter:author0019'],
      ]);
    });
  });

  it('a server before 1.5 gets the text queries', async () => {
    await withServer(DB({ version: '1.4.13' }, 7), async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer(), { pageSize: 3 });
      expect((await all(session, 'authors')).length).toBe(7);
      expect(session.warnings().join(' ')).toMatch(/older than 1\.5/);
      const q = server.requests.find((r) => r.path.endsWith('/documents') && r.query.toString().includes('cursorAfter'))!;
      expect(q.query.get('queries[1]')).toBe('cursorAfter("author0002")');
    });
  });

  it('related documents arrive expanded and are reduced to their ids', async () => {
    await withServer(DB(), async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer());
      const [post] = await all(session, 'posts');
      expect(post.author).toBe('author0000');
      expect(post.readers).toEqual(['author0001', 'author0002']);
      const [table] = await session.catalog(['posts', 'authors']);
      expect(table.columns.map((c) => [c.name, c.source, c.pgType])).toEqual([
        ['id', '$id', 'text'],
        ['created_at', '$createdAt', 'timestamptz'],
        ['updated_at', '$updatedAt', 'timestamptz'],
        ['title', 'title', 'varchar(200)'],
        ['author', 'author', 'text'],
        ['readers', 'readers', 'text[]'],
      ]);
      expect(table.foreignKeys).toEqual([{ name: '', column: 'author', refTable: 'authors', refColumn: 'id', onDelete: 'CASCADE' }]);
      // Not picked: no foreign key to it.
      const [alone] = await session.catalog(['posts']);
      expect(alone.foreignKeys).toEqual([]);
      expect((await session.notMigrated()).map((e) => e.kind)).toEqual(['permission', 'feature']);
    });
  });

  it('reads attributes from /attributes when the listing does not carry them', async () => {
    await withServer(DB({ attributesApart: true }), async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer());
      const [t] = await session.catalog(['authors']);
      expect(t.columns.map((c) => c.name)).toEqual(['id', 'created_at', 'updated_at', 'name']);
      expect(server.requests.some((r) => r.path.endsWith('/collections/authors/attributes'))).toBe(true);
    });
  });

  it('an attribute named id keeps its name; the document id lands in "$id"', async () => {
    const coll = awCollection('things', 'things', [attr('id', 'integer'), attr('created_at', 'string', { size: 10 })]);
    await withServer({ databases: [{ id: 'main', name: 'main', collections: [{ def: coll, documents: [] }] }] }, async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer());
      const [t] = await session.catalog(['things']);
      expect(t.columns.map((c) => `${c.name}<${c.source}`)).toEqual(['$id<$id', '$createdAt<$createdAt', 'updated_at<$updatedAt', 'id<id', 'created_at<created_at']);
      expect(t.primaryKey).toEqual(['$id']);
    });
  });

  it('several databases: a collection name they share gets the database ID in front; a name with spaces uses the ID', async () => {
    const opts: FakeAwOptions = {
      databases: [
        { id: 'main', name: 'Main', collections: [{ def: awCollection('orders', 'orders', []), documents: [] }, { def: awCollection('c2', 'Blog Posts', []), documents: [] }] },
        { id: 'archive', name: 'Archive', collections: [{ def: awCollection('orders', 'orders', []), documents: [] }] },
      ],
    };
    await withServer(opts, async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer());
      expect((await session.tables()).map((t) => [t.name, t.source])).toEqual([
        ['main_orders', 'main/orders'],
        ['c2', 'main/Blog Posts'],
        ['archive_orders', 'archive/orders'],
      ]);
      expect((await session.summary()).database).toBe(FAKE_PROJECT);
      const one = await AppwriteSession.open(creds(server.port, { databaseId: 'archive' }), loopbackDialer());
      expect((await one.tables()).map((t) => t.name)).toEqual(['orders']);
      const none = await AppwriteSession.open(creds(server.port, { databaseId: 'nope' }), loopbackDialer()).catch((e) => e);
      expect(none).toMatchObject({ code: 'not_supported', message: 'The Appwrite project has no database with this ID.' });
    });
  });

  it('a wrong key, an unknown project and a missing scope read as fixed messages, never the server text', async () => {
    await withServer(DB({ noDocumentsScope: true }), async (server) => {
      const bad = await AppwriteSession.open(creds(server.port, { apiKey: 'standard_wrong' }), loopbackDialer()).catch((e) => e);
      expect(bad).toMatchObject({ code: 'auth_failed', message: APPWRITE_ERROR_MESSAGES.auth_failed });
      const project = await AppwriteSession.open(creds(server.port, { projectId: 'other' }), loopbackDialer()).catch((e) => e);
      expect(project).toMatchObject({ code: 'auth_failed', message: 'Appwrite has no project with this ID at this endpoint.' });
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer());
      const scope = await session.tables().catch((e) => e);
      expect(scope).toMatchObject({ code: 'not_allowed', message: APPWRITE_ERROR_MESSAGES.not_allowed });
      expect(scope.message).not.toMatch(/service\.example\.com/);
    });
  });

  it('a server that is not Appwrite is the one connect failure', async () => {
    const html = () => ({ status: 404, body: '<html>nope</html>', headers: { 'content-type': 'text/html' } });
    await withServer(DB({ hook: html }), async (server) => {
      const err = await AppwriteSession.open(creds(server.port), loopbackDialer()).catch((e) => e);
      expect(err).toMatchObject({ code: 'unreachable', message: SOURCE_CONNECT_FAILED });
    });
    await withServer(DB({ hook: (r) => (r.path === '/v1/health/version' ? { status: 200, body: '{"ok":true}' } : undefined) }), async (server) => {
      const err = await AppwriteSession.open(creds(server.port), loopbackDialer()).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    });
  });

  it('a redirect is refused, not followed', async () => {
    const hook = (r: { path: string }) => (r.path === '/v1/databases' ? { status: 302, headers: { location: 'https://169.254.169.254/latest' } } : undefined);
    await withServer(DB({ hook }), async (server) => {
      const err = await AppwriteSession.open(creds(server.port), loopbackDialer()).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(server.requests.map((r) => r.path)).toEqual(['/v1/health/version', '/v1/databases']);
    });
  });

  it('TLS: no CA fails, the CA verifies, trust is the explicit opt-in; another name is refused', async () => {
    await withServer(DB(), async (server) => {
      const noCa = await AppwriteSession.open(creds(server.port, { caCertificate: undefined }), loopbackDialer()).catch((e) => e);
      expect(noCa.message).toBe(SOURCE_CONNECT_FAILED);
      await expect(AppwriteSession.open(creds(server.port), loopbackDialer())).resolves.toBeInstanceOf(AppwriteSession);
      await expect(AppwriteSession.open(creds(server.port, { caCertificate: undefined, trustCertificate: true }), loopbackDialer())).resolves.toBeInstanceOf(AppwriteSession);
      const other = await AppwriteSession.open(
        appwriteCredentialsFromInput({ endpoint: `https://other.example.com:${server.port}/v1`, projectId: FAKE_PROJECT, apiKey: FAKE_KEY, caCertificate: cert!.cert }),
        loopbackDialer(),
      ).catch((e) => e);
      expect(other.message).toBe(SOURCE_CONNECT_FAILED);
    });
  });

  it('a page above the response cap is read again at half the size; a single document above it fails with the cap message', async () => {
    const big = authors(8).map((x) => ({ ...x, name: 'x'.repeat(600_000) }));
    const opts: FakeAwOptions = { databases: [{ id: 'main', name: 'main', collections: [{ def: AUTHORS, documents: big }] }] };
    await withServer(opts, async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer(), { limits: { maxResponseBytes: 4 * 1024 * 1024 }, pageSize: 8 });
      expect((await all(session, 'authors')).length).toBe(8);
      const limits = server.requests.filter((r) => r.path.endsWith('/documents')).map((r) => parseQueries(r.query).list[0].values[0]);
      expect(limits.slice(0, 3)).toEqual([20, 8, 4]);
    });
    const huge = [{ ...authors(1)[0], name: 'x'.repeat(5 * 1024 * 1024) }];
    await withServer({ databases: [{ id: 'main', name: 'main', collections: [{ def: AUTHORS, documents: huge }] }] }, async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer(), { limits: { maxResponseBytes: 4 * 1024 * 1024 }, pageSize: 4 });
      // The size sample is too large too: the size is then unknown, not an error.
      expect((await session.tables())[0].bytes).toBeNull();
      await expect(all(session, 'authors')).rejects.toThrow(SOURCE_SENT_TOO_MUCH);
    });
  });

  it('a total at Appwrite\'s count limit is "at least": size unknown, and a warning says so', async () => {
    const hook = (r: { path: string; query: URLSearchParams }) => {
      if (!r.path.endsWith('/collections/authors/documents')) return undefined;
      return { status: 200, body: JSON.stringify({ total: 5000, documents: authors(2) }), headers: { 'content-type': 'application/json' } };
    };
    await withServer(DB({ hook }), async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer());
      const t = (await session.tables()).find((x) => x.name === 'authors')!;
      expect(t.rows).toBeNull();
      expect(t.bytes).toBeNull();
      expect((await session.summary()).counts.rows).toBeNull();
      expect(session.warnings().join(' ')).toMatch(/at most 5000 documents per collection; 1 collection\(s\) \(authors\)/);
    });
  });

  it('a server that answers the same page again is stopped, not looped', async () => {
    const hook = (r: { path: string }) =>
      r.path.endsWith('/collections/authors/documents') ? { status: 200, body: JSON.stringify({ total: 2, documents: authors(2) }), headers: { 'content-type': 'application/json' } } : undefined;
    await withServer(DB({ hook }), async (server) => {
      const session = await AppwriteSession.open(creds(server.port), loopbackDialer(), { pageSize: 2 });
      await expect(all(session, 'authors')).rejects.toThrow(/out of order/);
    });
  });
});
