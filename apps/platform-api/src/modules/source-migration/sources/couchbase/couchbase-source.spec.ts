import { SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { couchbaseCredentialsFromInput } from './couchbase-credentials';
import {
  BUCKET_NOT_FOUND,
  classifyCouchbaseError,
  COUCHBASE_ERROR_MESSAGES,
  couchbaseCollectionNames,
  CouchbaseQueryError,
  CouchbaseSession,
  isCouchbaseUnit,
  keyspace,
  NEEDS_PRIMARY_INDEX,
  OVERSIZED_DOCUMENT_BYTES,
  parseCouchbaseVersion,
  parseExactJson,
  SOURCE_SENT_TOO_MUCH,
  type CouchbasePage,
} from './couchbase-source';
import { fakeCluster, manyDocs, type FakeClusterOptions } from './fake-couchbase.testing-spec';

const creds = (over: Record<string, unknown> = {}, allowNoBucket = false) =>
  couchbaseCredentialsFromInput({ host: 'cb.example.com', bucket: 'travel', username: 'reader', password: 'pw-secret-1', ...over }, { allowNoBucket });

const dialer = (srv?: Array<{ name: string; port: number; priority: number; weight: number }>) =>
  new SafeDialer({
    warn: () => undefined,
    // No real DNS in a test: every name answers with a fixed public address.
    resolve: async () => [{ address: '93.184.215.14', family: 4 }],
    ...(srv
      ? {
          publicDns: {
            resolve: async () => [{ address: '93.184.215.14', family: 4 }],
            resolveSrv: async () => srv,
            resolveTxt: async () => [],
          } as any,
        }
      : {}),
  });

async function open(opts: FakeClusterOptions, c = creds(), dial = dialer()) {
  const cluster = fakeCluster(opts);
  const session = await CouchbaseSession.open(c, dial, { fetch: cluster.fetch });
  return { session, cluster };
}

async function all(session: CouchbaseSession, unit: string, after = ''): Promise<CouchbasePage[]> {
  const out: CouchbasePage[] = [];
  for await (const p of session.pages(unit, after)) out.push(p);
  return out;
}

describe('the Query service client', () => {
  it('sends every statement read-only, with Basic auth, to https://<host>:18093/query/service, and values as arguments', async () => {
    const { session, cluster } = await open({ collections: { 'inventory.hotel': { docs: manyDocs('h', 3) } } });
    await session.summary();
    await all(session, 'inventory.hotel');
    expect(cluster.calls.length).toBeGreaterThan(3);
    for (const call of cluster.calls) {
      expect(call.url).toBe('https://cb.example.com:18093/query/service');
      expect(call.body.readonly).toBe(true);
      expect(call.headers.authorization).toBe(`Basic ${Buffer.from('reader:pw-secret-1').toString('base64')}`);
      // The password is in the header only, never in a statement or an argument.
      expect(JSON.stringify(call.body)).not.toContain('pw-secret-1');
    }
    const keyspaces = cluster.calls.find((c) => c.body.statement.includes('system:keyspaces'))!;
    expect(keyspaces.body.statement).not.toContain('travel');
    expect(keyspaces.body.args?.[0]).toBe('travel');
  });

  it('a refused login is auth_failed, a missing role not_allowed, a missing bucket its own message', async () => {
    await expect(open({ collections: {}, password: 'other' })).rejects.toMatchObject({ code: 'auth_failed', message: COUCHBASE_ERROR_MESSAGES.auth_failed });
    await expect(
      open({ collections: {}, before: (s) => (s.includes('DS_VERSION') ? { error: { code: 13014, msg: 'User does not have credentials' } } : undefined) }),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    const { session } = await open({ collections: { 'inventory.hotel': { docs: [] } } }, creds({ bucket: 'missing' }));
    await expect(session.collections()).rejects.toMatchObject({ code: 'not_allowed', message: BUCKET_NOT_FOUND });
  });

  it('any other failure before the cluster answers reads as the one connect failure', async () => {
    await expect(open({ collections: {}, downHosts: ['cb.example.com'] })).rejects.toMatchObject({ message: SOURCE_CONNECT_FAILED });
    await expect(open({ collections: {}, before: () => ({ status: 502 }) })).rejects.toMatchObject({ message: SOURCE_CONNECT_FAILED });
    const tls = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    expect(classifyCouchbaseError(tls).message).toBe(SOURCE_CONNECT_FAILED);
    // The server's own error text is never what the user reads.
    expect(classifyCouchbaseError(new CouchbaseQueryError(5000, 'internal: /opt/couchbase secret path')).message).toBe(SOURCE_CONNECT_FAILED);
  });

  it('refuses servers before 7.0', async () => {
    await expect(open({ collections: {}, version: '6.6.0-7909-enterprise' })).rejects.toMatchObject({ code: 'not_supported' });
    expect(parseCouchbaseVersion('7.2.4-7070-enterprise')).toEqual({ label: 'Couchbase Server 7.2.4', major: 7, minor: 2 });
  });

  it('tries the next host when one does not answer, and reads Capella SRV records through the public resolver', async () => {
    const multi = creds({ host: undefined, connectionString: 'couchbases://n1.example.com,n2.example.com' });
    const { cluster } = await open({ collections: {}, downHosts: ['n1.example.com'] }, multi);
    expect(cluster.calls.map((c) => new URL(c.url).hostname)).toEqual(['n1.example.com', 'n2.example.com']);

    const srv = [
      { name: 'cb-1.abc.cloud.couchbase.com.', port: 11207, priority: 10, weight: 1 },
      { name: 'cb-0.abc.cloud.couchbase.com', port: 11207, priority: 0, weight: 1 },
    ];
    const capella = creds({ host: undefined, connectionString: 'couchbases://cb.abc.cloud.couchbase.com' });
    const viaSrv = await open({ collections: {} }, capella, dialer(srv));
    // Lowest priority first, the trailing dot dropped, always the Query service port (never the SRV's data port).
    expect(viaSrv.cluster.calls[0].url).toBe('https://cb-0.abc.cloud.couchbase.com:18093/query/service');

    // A target outside the seed's own domain is ignored, as for mongodb+srv; with none left, the seed itself is tried.
    const foreign = await open({ collections: {} }, capella, dialer([{ name: 'evil.example.net', port: 18093, priority: 0, weight: 1 }]));
    expect(foreign.cluster.calls[0].url).toBe('https://cb.abc.cloud.couchbase.com:18093/query/service');
  });
});

describe('the bucket list (a validate without a bucket)', () => {
  it("goes through the dialer's fetch with its limits and sends one read-only catalogue statement, names as data", async () => {
    const dial = dialer();
    const cluster = fakeCluster({ collections: {}, buckets: ['travel', 'beer-sample', 'bad`name', 'x'.repeat(101)] });
    const viaDialer = jest.spyOn(dial, 'fetch').mockReturnValue(cluster.fetch);
    const session = await CouchbaseSession.open(creds({ bucket: '' }, true), dial);
    expect(viaDialer).toHaveBeenCalledWith(expect.objectContaining({ maxResponseBytes: expect.any(Number), timeoutMs: expect.any(Number) }));
    // Names the server sends that are not bucket names never reach the answer.
    expect(await session.buckets(200)).toEqual([{ name: 'beer-sample' }, { name: 'travel' }]);
    expect(cluster.calls.map((c) => c.body.statement)).toEqual(['SELECT RAW DS_VERSION()', 'SELECT RAW b.name FROM system:buckets AS b ORDER BY b.name LIMIT $1']);
    for (const call of cluster.calls) {
      expect(call.body.readonly).toBe(true);
      expect(call.url).toBe('https://cb.example.com:18093/query/service');
    }
    expect(cluster.calls[1].body.args).toEqual([201]);
  });

  it('a refused catalogue read keeps the fixed messages', async () => {
    const { session } = await open(
      { collections: {}, before: (s) => (s.includes('system:buckets') ? { error: { code: 13014, msg: 'User does not have credentials to run SELECT queries on system:buckets' } } : undefined) },
      creds({ bucket: '' }, true),
    );
    await expect(session.buckets(200)).rejects.toMatchObject({ code: 'not_allowed', message: COUCHBASE_ERROR_MESSAGES.not_allowed });
  });
});

describe('collections and names', () => {
  it('lists the bucket collections with counts; a collection without an index is reported, not read', async () => {
    const { session } = await open({
      collections: {
        '_default._default': { docs: manyDocs('d', 2) },
        'inventory.hotel': { docs: manyDocs('h', 5) },
        'inventory.legacy': { docs: manyDocs('l', 1), noIndex: true },
      },
      indexes: 3,
    });
    const catalog = await session.introspect();
    expect(catalog.units.map((u) => [u.name, u.estimatedRows])).toEqual([
      ['_default._default', 2],
      ['inventory.hotel', 5],
    ]);
    expect(catalog.notMigrated).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'collection', name: 'inventory.legacy', reason: NEEDS_PRIMARY_INDEX('`travel`.`inventory`.`legacy`') }),
        expect.objectContaining({ kind: 'index', count: 3 }),
        expect.objectContaining({ kind: 'feature' }),
      ]),
    );
    const summary = await session.summary();
    expect(summary).toMatchObject({ bucket: 'travel', counts: { units: 3, rows: 8 }, canWrite: false, version: 'Couchbase Server 7.6.2' });
  });

  it('warns when the login holds a write role', async () => {
    const { session } = await open({ collections: { 'inventory.hotel': { docs: [] } }, roles: [{ role: 'data_writer', bucket_name: 'travel' }] });
    expect((await session.summary()).canWrite).toBe(true);
  });

  it('names: the default collection takes the bucket name, the default scope keeps the collection name, others scope_collection', () => {
    const names = couchbaseCollectionNames('travel-sample', ['_default._default', '_default.users', 'inventory.hotel', 'inventory.air-line']);
    expect(Object.fromEntries(names)).toEqual({
      '_default._default': 'travel_sample',
      '_default.users': 'users',
      'inventory.hotel': 'inventory_hotel',
      'inventory.air-line': 'inventory_air_line',
    });
  });

  it('keyspaces are built from checked names only', () => {
    expect(keyspace('travel', 'inventory.hotel')).toBe('`travel`.`inventory`.`hotel`');
    expect(() => keyspace('trav`el', 'inventory.hotel')).toThrow();
    expect(() => keyspace('travel', 'inventory.ho`tel')).toThrow();
    expect(isCouchbaseUnit('_system.x')).toBe(false);
    expect(isCouchbaseUnit('nodot')).toBe(false);
  });
});

describe('reading documents', () => {
  it('pages through a collection in key order and resumes after a key', async () => {
    const { session, cluster } = await open({ collections: { 'inventory.hotel': { docs: manyDocs('h', 450) } } });
    const pages = await all(session, 'inventory.hotel');
    expect(pages.map((p) => p.documents.length)).toEqual([200, 200, 50]);
    const ids = pages.flatMap((p) => p.documents.map((d) => d.id));
    expect(new Set(ids).size).toBe(450);
    expect(ids[0]).toBe('h0000');
    const resumed = await all(session, 'inventory.hotel', 'h0399');
    expect(resumed.flatMap((p) => p.documents.map((d) => d.id))[0]).toBe('h0400');
    const pageCall = cluster.calls.find((c) => c.body.statement.startsWith('SELECT META(c).id'))!;
    expect(pageCall.body.args).toEqual(['', OVERSIZED_DOCUMENT_BYTES, 200]);
  });

  it('withholds the body of an oversized document, reports binary and non-object documents', async () => {
    const { session } = await open({
      collections: {
        'inventory.hotel': {
          docs: [
            { id: 'a', json: '{"ok":true}' },
            { id: 'b', json: '{"big":1}', size: OVERSIZED_DOCUMENT_BYTES + 1 },
            { id: 'c' },
            { id: 'd', json: '[1,2]' },
            { id: 'e', json: '"bare"' },
          ],
        },
      },
    });
    const [page] = await all(session, 'inventory.hotel');
    expect(page.documents.map((d) => [d.id, d.skip ?? 'doc'])).toEqual([
      ['a', 'doc'],
      ['b', 'oversized'],
      ['c', 'binary'],
      ['d', 'not-object'],
      ['e', 'not-object'],
    ]);
    expect(page.documents[1].doc).toBeUndefined();
  });

  it('keeps numbers a double cannot hold as their text, and counts them', async () => {
    const { session } = await open({
      collections: { 'inventory.hotel': { docs: [{ id: 'a', json: '{"id":9007199254740993,"price":12.5,"exact":12345678901234567890.5,"small":42}' }] } },
    });
    const [page] = await all(session, 'inventory.hotel');
    expect(page.documents[0].doc).toEqual({ id: '9007199254740993', price: 12.5, exact: '12345678901234567890.5', small: 42 });
    expect(page.bigNumbers).toBe(2);
    const stats = { bigNumbers: 0 };
    expect(parseExactJson('[1e400, -0, 1.0]', stats)).toEqual(['1e400', -0, 1]);
    expect(stats.bigNumbers).toBe(1);
  });

  it('halves the page while an answer is above the response limit', async () => {
    const { session, cluster } = await open({ collections: { 'inventory.hotel': { docs: manyDocs('h', 120) } }, maxRowsPerAnswer: 30 });
    const pages = await all(session, 'inventory.hotel');
    expect(pages.flatMap((p) => p.documents).length).toBe(120);
    const limits = cluster.calls.filter((c) => c.body.statement.startsWith('SELECT META(c).id')).map((c) => c.body.args?.[2]);
    expect(limits.slice(0, 4)).toEqual([200, 100, 50, 25]);
  });

  it('a single document above the limit fails as the source sending too much', async () => {
    const { session } = await open({ collections: { 'inventory.hotel': { docs: manyDocs('h', 2) } }, maxRowsPerAnswer: 0 });
    const err = await all(session, 'inventory.hotel').catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
  });
});

describe('the proposal', () => {
  it('maps each readable collection to a basefyio collection with the fields of a sample, and lists what will not come across', async () => {
    const { session } = await open({
      collections: {
        '_default._default': { docs: manyDocs('d', 3) },
        'inventory.hotel': {
          docs: [
            { id: 'h1', json: '{"name":"A","stars":4,"geo":{"lat":1.5}}' },
            { id: 'h2', json: '{"name":"B","stars":5,"$bad":1}' },
            { id: 'h3' },
            { id: 'h4', json: '{"n":12345678901234567890}' },
          ],
        },
      },
    });
    const proposal = await session.propose({ sampleSize: 50 });
    expect(proposal).toMatchObject({ version: 1, source: 'couchbase', target: 'NOSQL', sampled: { '_default._default': 3, 'inventory.hotel': 4 } });
    expect(proposal.units.map((u) => [u.source, u.target])).toEqual([
      ['_default._default', 'travel'],
      ['inventory.hotel', 'inventory_hotel'],
    ]);
    const hotel = proposal.units[1];
    expect(hotel.fields.map((f: any) => f.path ?? f.name)).toEqual(expect.arrayContaining(['name', 'stars']));
    const reasons = proposal.notMigrated.map((e) => `${e.kind}:${e.reason}`).join('\n');
    expect(reasons).toMatch(/document:.*"\$"/);
    expect(reasons).toMatch(/document:.*not JSON objects/);
    expect(reasons).toMatch(/value:.*kept as text/);
    expect((proposal.notes ?? []).join(' ')).toMatch(/_id/);
  });
});
