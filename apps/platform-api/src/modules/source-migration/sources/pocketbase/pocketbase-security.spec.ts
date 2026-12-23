/**
 * Security of the PocketBase source, through the real SafeDialer.fetch against a fake PocketBase served over real
 * HTTPS (fake-pocketbase.testing-spec.ts): every request goes to a checked address, TLS is verified against the name
 * the user gave (a self-signed server needs its CA or the explicit trust choice), a redirect is refused, answers are
 * capped, only GET is sent apart from the one sign-in POST, and no password or token reaches a URL or a message.
 */
import { Socket } from 'net';
import { SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { SOURCE_SENT_TOO_MUCH } from '../rest-collections/rest-http';
import { pocketbaseCredentialsFromInput } from './pocketbase-credentials';
import { LEGACY_ADMIN_AUTH_PATH, POCKETBASE_ERROR_MESSAGES, PocketbaseSession, SUPERUSER_AUTH_PATH } from './pocketbase-source';
import {
  FAKE_TOKEN,
  fakePocketbase,
  loopbackDialer,
  pbCollection,
  pbSystemCollections,
  pbUsers,
  serveHttps,
  testCertificate,
  type FakeHttpsServer,
  type FakePbOptions,
  type TestCert,
} from './fake-pocketbase.testing-spec';

const PASSWORD = 'Sup3r-Secret-PB!';
const cert = testCertificate(['pb.example.com']);
const d = cert ? describe : describe.skip;

const AUTHORS = pbCollection('pbc_authors', 'authors', [{ name: 'name', type: 'text' }]);
const records = (n: number, pad = '') => Array.from({ length: n }, (_, i) => ({ id: `a${String(i).padStart(14, '0')}`, name: `Author ${i}${pad}`, created: '2024-01-01 00:00:00.000Z', updated: '' }));

async function withServer<T>(opts: FakePbOptions, fn: (server: FakeHttpsServer, c: TestCert) => Promise<T>): Promise<T> {
  const server = await serveHttps(cert!, fakePocketbase(opts));
  try {
    return await fn(server, cert!);
  } finally {
    await server.close();
  }
}

const creds = (port: number, over: Record<string, unknown> = {}) =>
  pocketbaseCredentialsFromInput({ url: `https://pb.example.com:${port}`, email: 'admin@example.com', password: PASSWORD, caCertificate: cert!.cert, ...over });

describe('the source is only reached at checked public addresses', () => {
  let connectSpy: jest.SpyInstance;
  beforeEach(() => {
    connectSpy = jest.spyOn(Socket.prototype, 'connect');
  });
  afterEach(() => connectSpy.mockRestore());

  it.each([['10.1.2.3'], ['127.0.0.1'], ['::1'], ['::ffff:127.0.0.1'], ['169.254.169.254'], ['fd00:ec2::254'], ['203.0.113.9'], ['0.0.0.0']])(
    'refuses a name answering with %s, before any socket is opened',
    async (address) => {
      const calls: string[] = [];
      const dialer = new SafeDialer({
        denyCidrs: '203.0.113.0/24',
        warn: () => undefined,
        resolve: async (host) => {
          calls.push(host);
          return [{ address, family: address.includes(':') ? 6 : 4 }];
        },
      });
      const err = await PocketbaseSession.open(pocketbaseCredentialsFromInput({ url: 'https://pb.example.com', email: 'a@b.co', password: PASSWORD }), dialer).catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(calls).toEqual(['pb.example.com']);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it.each([['localhost'], ['10.0.0.8'], ['169.254.169.254'], ['metadata.google.internal'], ['pocketbase'], ['pb.svc.cluster.local']])(
    'refuses the host %s typed directly, without a lookup',
    async (host) => {
      const calls: string[] = [];
      const resolve = async (h: string) => (calls.push(h), []);
      const dialer = new SafeDialer({ denyCidrs: '', warn: () => undefined, publicDns: { resolve, resolveSrv: async () => [], resolveTxt: async () => [] } });
      const err = await PocketbaseSession.open(pocketbaseCredentialsFromInput({ url: `https://${host}:8090`, email: 'a@b.co', password: PASSWORD }), dialer).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(calls).toEqual([]);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );
});

d('over HTTPS, through the safe dialer', () => {
  it('signs in once with POST, then only reads with GET; the token travels in the header only', async () => {
    await withServer({ collections: [{ def: AUTHORS, records: records(3) }] }, async (server) => {
      const dialer = loopbackDialer();
      const session = await PocketbaseSession.open(creds(server.port), dialer);
      await session.summary();
      const pages = [];
      for await (const p of session.pages('authors', ['id', 'name'])) pages.push(p);
      await session.close();
      expect(pages.flat().map((r) => r.id)).toEqual(records(3).map((r) => r.id));
      // Every request went through the dialer's check (one per request).
      expect(dialer.checks).toBe(server.requests.length);
      const posts = server.requests.filter((r) => r.method !== 'GET');
      expect(posts.map((r) => [r.method, r.path])).toEqual([['POST', SUPERUSER_AUTH_PATH]]);
      expect(JSON.parse(posts[0].body)).toEqual({ identity: 'admin@example.com', password: PASSWORD });
      for (const r of server.requests.filter((x) => x.method === 'GET')) {
        expect(r.headers.authorization).toBe(FAKE_TOKEN);
        expect(r.path + r.query.toString()).not.toContain(PASSWORD);
        expect(r.path + r.query.toString()).not.toContain(FAKE_TOKEN);
      }
      expect(session.requests.every((r) => r.method === 'GET' || r.url.endsWith(SUPERUSER_AUTH_PATH))).toBe(true);
    });
  });

  it('a superuser token signs in without any POST', async () => {
    await withServer({ collections: [{ def: AUTHORS, records: [] }] }, async (server) => {
      const session = await PocketbaseSession.open(creds(server.port, { email: undefined, password: undefined, token: FAKE_TOKEN }), loopbackDialer());
      expect((await session.tables()).map((t) => t.name)).toEqual(['authors']);
      expect(server.requests.every((r) => r.method === 'GET')).toBe(true);
      const bad = await PocketbaseSession.open(creds(server.port, { email: undefined, password: undefined, token: 'other.token.sig' }), loopbackDialer()).catch((e) => e);
      expect(bad).toMatchObject({ code: 'auth_failed', message: POCKETBASE_ERROR_MESSAGES.auth_failed });
    });
  });

  it('verifies the certificate: a self-signed server fails as the one connect failure unless its CA is given or trusted', async () => {
    await withServer({ collections: [] }, async (server) => {
      const noCa = await PocketbaseSession.open(creds(server.port, { caCertificate: undefined }), loopbackDialer()).catch((e) => e);
      expect(noCa).toBeInstanceOf(SourceError);
      expect(noCa.message).toBe(SOURCE_CONNECT_FAILED);
      expect(server.requests).toEqual([]);
      const warned: string[] = [];
      const dialer = loopbackDialer();
      (dialer as any).warn = (m: string) => warned.push(m);
      const trusted = await PocketbaseSession.open(creds(server.port, { caCertificate: undefined, trustCertificate: true }), dialer);
      await trusted.close();
      expect(warned.join(' ')).toMatch(/certificate not verified/);
    });
  });

  it('a certificate for another name is refused', async () => {
    const other = testCertificate(['other.example.com'])!;
    const server = await serveHttps(other, fakePocketbase({ collections: [] }));
    try {
      const err = await PocketbaseSession.open(creds(server.port, { caCertificate: other.cert }), loopbackDialer()).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    } finally {
      await server.close();
    }
  });

  it('a redirect is not followed: the credentials never reach another host', async () => {
    const hook = (r: { path: string }) => (r.path === SUPERUSER_AUTH_PATH ? { status: 307, headers: { location: 'https://evil.example.net/steal' } } : undefined);
    await withServer({ collections: [], hook }, async (server) => {
      const dialer = loopbackDialer();
      const err = await PocketbaseSession.open(creds(server.port), dialer).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(dialer.checks).toBe(1);
      expect(server.requests).toHaveLength(1);
    });
  });

  it('a refused login is told apart; a server that is not PocketBase reads as the one connect failure', async () => {
    await withServer({ collections: [] }, async (server) => {
      const err = await PocketbaseSession.open(creds(server.port, { password: 'wrong-password' }), loopbackDialer()).catch((e) => e);
      expect(err).toMatchObject({ code: 'auth_failed', message: POCKETBASE_ERROR_MESSAGES.auth_failed });
      expect(err.message).not.toContain('wrong-password');
    });
    await withServer({ collections: [], hook: () => ({ status: 404, body: '<html>nginx</html>' }) }, async (server) => {
      const err = await PocketbaseSession.open(creds(server.port), loopbackDialer()).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      // The superuser path, then the admin path of servers before 0.23: nothing else.
      expect(server.requests.map((r) => r.path)).toEqual([SUPERUSER_AUTH_PATH, LEGACY_ADMIN_AUTH_PATH]);
    });
  });

  it('signs in on a server before 0.23 at the admin path and reads its collection shape', async () => {
    const legacy = {
      id: 'l1', name: 'notes', type: 'base', system: false, listRule: null,
      schema: [{ name: 'body', type: 'text', options: {} }],
      indexes: [],
    };
    const recs = [{ id: 'n00000000000001', body: 'hi', created: '2023-01-01 00:00:00.000Z', updated: '2023-01-02 00:00:00.000Z' }];
    await withServer({ legacy: true, collections: [{ def: legacy, records: recs }] }, async (server) => {
      const session = await PocketbaseSession.open(creds(server.port), loopbackDialer());
      expect(session.apiShape).toBe('legacy');
      expect((await session.summary()).version).toBe('PocketBase (before 0.23)');
      const [t] = await session.catalog(['notes']);
      expect(t.columns.map((c) => c.name)).toEqual(['id', 'body', 'created', 'updated']);
      expect(server.requests.slice(0, 2).map((r) => r.path)).toEqual([SUPERUSER_AUTH_PATH, LEGACY_ADMIN_AUTH_PATH]);
    });
  });

  it('caps every answer: a huge page is read again in smaller pages; one record above the cap fails', async () => {
    const big = records(40, 'x'.repeat(3000));
    await withServer({ collections: [{ def: AUTHORS, records: big }] }, async (server) => {
      const session = await PocketbaseSession.open(creds(server.port), loopbackDialer(), { limits: { maxResponseBytes: 32 * 1024 }, pageSize: 40 });
      const out = [];
      for await (const p of session.pages('authors', ['id', 'name'])) out.push(p);
      expect(out.flat()).toHaveLength(40);
      expect(out.length).toBeGreaterThan(1);
      const perPages = server.requests.filter((r) => r.path.endsWith('/records')).map((r) => Number(r.query.get('perPage')));
      expect(perPages.slice(0, 3)).toEqual([40, 20, 10]);
    });
    const huge = [{ id: 'h00000000000001', name: 'y'.repeat(64 * 1024) }];
    await withServer({ collections: [{ def: AUTHORS, records: huge }] }, async (server) => {
      const session = await PocketbaseSession.open(creds(server.port), loopbackDialer(), { limits: { maxResponseBytes: 32 * 1024 } });
      const err = await (async () => {
        for await (const _ of session.pages('authors', ['id', 'name'])) void _;
      })().catch((e) => e);
      expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
    });
  });

  it('pages in id order by the last id, escaping quotes and backslashes, and asks only for the copied fields', async () => {
    const odd = [{ id: 'a"b', name: '1' }, { id: 'a\\c', name: '2' }, { id: 'b', name: '3' }, { id: 'a', name: '0' }];
    await withServer({ collections: [{ def: AUTHORS, records: odd }] }, async (server) => {
      const session = await PocketbaseSession.open(creds(server.port), loopbackDialer(), { pageSize: 1 });
      const ids = [];
      for await (const p of session.pages('authors', ['id', 'name'])) ids.push(...p.map((r) => r.id));
      expect(ids).toEqual(['a', 'a"b', 'a\\c', 'b']);
      const reads = server.requests.filter((r) => r.path === '/api/collections/authors/records' && r.query.get('skipTotal') === '1');
      expect(reads.map((r) => r.query.get('filter'))).toEqual([null, 'id>"a"', 'id>"a\\"b"', 'id>"a\\\\c"', 'id>"b"']);
      expect(reads.every((r) => r.query.get('fields') === 'id,name' && r.query.get('sort') === 'id')).toBe(true);
    });
  });

  it('never asks for a password or token key, and leaves PocketBase\'s own collections and views out', async () => {
    const view = { ...pbCollection('pbc_v', 'post_titles', [{ name: 'title', type: 'text' }]), type: 'view' };
    const users = [{ id: 'u00000000000001', email: 'u@example.com', emailVisibility: false, verified: true, name: 'U', avatar: '', created: '', updated: '' }];
    await withServer({ collections: [...pbSystemCollections().map((def) => ({ def, records: [] })), { def: pbUsers(), records: users }, { def: view, records: [] }] }, async (server) => {
      const session = await PocketbaseSession.open(creds(server.port), loopbackDialer());
      expect((await session.tables()).map((t) => [t.name, t.source])).toEqual([['users', 'users (auth)']]);
      const notMigrated = await session.notMigrated();
      expect(notMigrated.map((e) => e.kind)).toEqual(['collection', 'view', 'auth', 'files', 'rule', 'feature']);
      const [t] = await session.catalog(['users']);
      expect(t.columns.map((c) => c.name)).toEqual(['id', 'email', 'emailVisibility', 'verified', 'name', 'avatar', 'created', 'updated']);
      for (const r of server.requests) {
        expect(r.query.get('fields') ?? '').not.toMatch(/password|tokenKey/);
        expect(r.path).not.toMatch(/_superusers\/records|_mfas|_otps/);
      }
    });
  });
});
