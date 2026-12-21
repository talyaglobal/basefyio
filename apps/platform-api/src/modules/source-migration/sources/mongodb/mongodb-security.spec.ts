/**
 * Security of the MongoDB source: every connection goes through the safe dialer. Seeds (typed or from an SRV
 * record) are checked before any socket opens, a member the server announces is never dialled, a name that
 * rebinds is refused on the socket's own lookup, and no password or server text reaches a user-facing message or
 * a log line. The announced-member cases run against a small wire-protocol fake (fake-mongo-wire.testing-spec.ts)
 * on loopback, with a raw driver as the negative control.
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 7).toString('base64');

import { Logger } from '@nestjs/common';
import { Socket } from 'net';
import { MongoClient } from 'mongodb';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { SafeDialError, SafeDialer } from '../../net/safe-dial';
import { connectFailureReason, SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { encryptRequired } from '../../../../common/crypto/field-crypto';
import { LoopbackDialer } from '../postgres/loopback-dialer.testing-spec';
import { startFakeWire, type FakeWire } from './fake-mongo-wire.testing-spec';
import { mongoCredentialsFromInput, serializeMongoCredentials } from './mongodb-credentials';
import { classifyMongoError, mongoClientOptions, MONGO_ERROR_MESSAGES, MongoSource, type MongoDns } from './mongodb-source';
import { MONGODB_JOB_NAME, MongoMigrationService, type MongoJobData } from './mongodb-migration.service';

const PASSWORD = 'Canary-Pa55word!';

function dialerAnswering(map: Record<string, string[]>) {
  const calls: string[] = [];
  const dialer = new SafeDialer({
    denyCidrs: '203.0.113.0/24',
    warn: () => undefined,
    resolve: async (host) => {
      calls.push(host);
      return (map[host] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
  });
  return { dialer, calls };
}

function noDns(): MongoDns & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    resolveSrv: async (n) => {
      asked.push(n);
      throw Object.assign(new Error('no'), { code: 'ENOTFOUND' });
    },
    resolveTxt: async (n) => {
      asked.push(n);
      throw Object.assign(new Error('no'), { code: 'ENODATA' });
    },
  };
}

function srvDns(records: Array<{ name: string; port: number }>, txt: string[][] = []): MongoDns {
  return { resolveSrv: async () => records, resolveTxt: async () => txt };
}

const creds = (connectionString: string, extra: { trustCertificate?: boolean } = {}) =>
  mongoCredentialsFromInput({ connectionString, database: 'app', ...extra });

describe('seeds are checked before any socket opens', () => {
  let connectSpy: jest.SpyInstance;
  beforeEach(() => {
    connectSpy = jest.spyOn(Socket.prototype, 'connect');
  });
  afterEach(() => connectSpy.mockRestore());

  it.each([
    ['private', '10.1.2.3'],
    ['private 172.16', '172.16.5.4'],
    ['private 192.168', '192.168.1.10'],
    ['loopback', '127.0.0.1'],
    ['loopback IPv6', '::1'],
    ['IPv4-mapped loopback', '::ffff:127.0.0.1'],
    ['link-local', '169.254.10.20'],
    ['cloud metadata', '169.254.169.254'],
    ['IPv6 ULA', 'fd00:ec2::254'],
    ['our own address (MIGRATION_DENY_CIDRS)', '203.0.113.9'],
    ['unspecified', '0.0.0.0'],
  ])('refuses a name answering with a %s address', async (_what, address) => {
    const { dialer, calls } = dialerAnswering({ 'db.example.com': [address] });
    const err = await new MongoSource({ dns: noDns() }).open(creds(`mongodb://u:${PASSWORD}@db.example.com/`), dialer).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('unreachable');
    expect(err.message).toBe(MONGO_ERROR_MESSAGES.not_allowed);
    expect(calls).toEqual(['db.example.com']);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it.each([['localhost'], ['127.0.0.1'], ['10.0.0.8'], ['169.254.169.254'], ['[::1]'], ['metadata.google.internal'], ['db.local'], ['mongo']])(
    'refuses the host %s typed directly',
    async (host) => {
      const { dialer, calls } = dialerAnswering({});
      const err = await new MongoSource({ dns: noDns() }).open(creds(`mongodb://${host}:27017/`), dialer).catch((e) => e);
      expect(err.code).toBe('unreachable');
      expect(calls).toEqual([]);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it('one refused seed in the list refuses the source, even when the first is public', async () => {
    const { dialer } = dialerAnswering({ 'a.example.com': ['93.184.216.34'], 'b.example.com': ['10.0.0.1'] });
    await expect(new MongoSource({ dns: noDns() }).open(creds('mongodb://a.example.com,b.example.com/'), dialer)).rejects.toMatchObject({
      code: 'unreachable',
      message: SOURCE_CONNECT_FAILED,
    });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('refuses the infrastructure ports even on a public address', async () => {
    const { dialer } = dialerAnswering({ 'db.example.com': ['93.184.216.34'] });
    for (const port of [2375, 2379, 6443, 10250, 22, 80]) {
      // The credential parser refuses these ports first (#630); override the port after parsing so the dialer's own check stays covered.
      const base = creds('mongodb://db.example.com:27017/');
      const withPort = { ...base, hosts: base.hosts.map((h) => ({ ...h, port })) };
      await expect(new MongoSource({ dns: noDns() }).open(withPort, dialer)).rejects.toMatchObject({
        code: 'unreachable',
        message: SOURCE_CONNECT_FAILED,
      });
    }
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('an SRV record pointing at a private address is refused', async () => {
    const { dialer } = dialerAnswering({ 'shard-00.ab1cd.example.net': ['10.0.0.7'] });
    const dns = srvDns([{ name: 'shard-00.ab1cd.example.net', port: 27017 }]);
    await expect(new MongoSource({ dns }).open(creds('mongodb+srv://cluster0.ab1cd.example.net/'), dialer)).rejects.toMatchObject({
      code: 'unreachable',
      message: SOURCE_CONNECT_FAILED,
    });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['another domain', 'evil.example.org'],
    ['the parent of the parent', 'x.example.net'],
    ['a look-alike suffix', 'shard.xab1cd.example.net'],
    ['the name itself', 'cluster0.ab1cd.example.net'],
  ])('an SRV target in %s is refused without a lookup', async (_what, target) => {
    const { dialer, calls } = dialerAnswering({ [target]: ['93.184.216.34'] });
    const dns = srvDns([{ name: target, port: 27017 }]);
    const err = await new MongoSource({ dns }).open(creds('mongodb+srv://cluster0.ab1cd.example.net/'), dialer).catch((e) => e);
    expect(err.code).toBe('unreachable');
    expect(calls).toEqual([]);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('an SRV target on an infrastructure port is refused', async () => {
    const { dialer } = dialerAnswering({ 'shard-00.ab1cd.example.net': ['93.184.216.34'] });
    const dns = srvDns([{ name: 'shard-00.ab1cd.example.net', port: 2379 }]);
    await expect(new MongoSource({ dns }).open(creds('mongodb+srv://cluster0.ab1cd.example.net/'), dialer)).rejects.toMatchObject({
      code: 'unreachable',
      message: SOURCE_CONNECT_FAILED,
    });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it.each([['tls=false'], ['ssl=false'], ['tlsInsecure=true'], ['loadBalanced=true'], ['proxyHost=10.0.0.1'], ['compressors=zlib'], ['authSource=admin', 'authSource=x']])(
    'a TXT record asking for %s is not used',
    async (...pairs) => {
      const { dialer } = dialerAnswering({ 'shard-00.ab1cd.example.net': ['93.184.216.34'] });
      const dns = srvDns([{ name: 'shard-00.ab1cd.example.net', port: 27017 }], pairs.length > 1 ? pairs.map((p) => [p]) : [[pairs[0]]]);
      const err = await new MongoSource({ dns }).open(creds('mongodb+srv://cluster0.ab1cd.example.net/'), dialer).catch((e) => e);
      expect(err.code).toBe('not_supported');
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );
});

describe('the driver gets no way around the dialer', () => {
  const { dialer } = dialerAnswering({});
  const seed = { host: 'db.example.com', port: 27017 };

  it('one direct connection, our lookup, verified TLS, no compression, no proxy', () => {
    const o = mongoClientOptions(creds(`mongodb://u:${PASSWORD}@db.example.com/`), seed, dialer, 'admin') as Record<string, unknown>;
    expect(o.directConnection).toBe(true);
    expect(typeof o.lookup).toBe('function');
    expect(o.tls).toBe(true);
    expect(o.rejectUnauthorized).toBe(true);
    expect(o.servername).toBe('db.example.com');
    expect(typeof o.checkServerIdentity).toBe('function');
    expect(o.compressors).toEqual(['none']);
    for (const key of [
      'tlsInsecure', 'tlsAllowInvalidCertificates', 'tlsAllowInvalidHostnames', 'tlsCAFile', 'tlsCertificateKeyFile',
      'proxyHost', 'proxyPort', 'loadBalanced', 'srvHost', 'srvMaxHosts', 'autoEncryption', 'replicaSet',
    ]) {
      expect(o).not.toHaveProperty(key);
    }
  });

  it('options in the string that would change where or how we connect are refused', () => {
    for (const q of [
      'tls=false', 'ssl=false', 'tlsInsecure=true', 'tlsAllowInvalidCertificates=true', 'tlsAllowInvalidHostnames=true',
      'tlsCAFile=/etc/passwd', 'tlsCertificateKeyFile=/etc/passwd', 'proxyHost=10.0.0.1', 'compressors=zlib',
      'loadBalanced=true', 'authMechanism=MONGODB-X509', 'authMechanism=GSSAPI', 'authMechanism=MONGODB-AWS',
      'authMechanismProperties=ENVIRONMENT:azure', 'directConnection=false&srvServiceName=evil', 'unknownOption=1',
    ]) {
      expect(() => creds(`mongodb://db.example.com/?${q}`)).toThrow();
    }
  });

  it('trusting the certificate only turns verification off; TLS stays on', () => {
    const o = mongoClientOptions(creds('mongodb://db.example.com/', { trustCertificate: true }), seed, dialer, 'admin') as Record<string, unknown>;
    expect(o.tls).toBe(true);
    expect(o.rejectUnauthorized).toBe(false);
  });

  it('the lookup it gets refuses a private answer', async () => {
    const { dialer: d } = dialerAnswering({ 'db.example.com': ['10.0.0.1'] });
    const o = mongoClientOptions(creds('mongodb://db.example.com/'), seed, d, 'admin') as { lookup: (...a: any[]) => void };
    const err = await new Promise((resolve) => o.lookup('db.example.com', { all: true }, (e: unknown) => resolve(e)));
    expect(err).toMatchObject({ code: 'not_allowed' });
  });
});

describe('against a live wire server (loopback fake)', () => {
  let primary: FakeWire;
  let member: FakeWire;

  beforeEach(async () => {
    member = await startFakeWire({ setName: 'rs0' });
    primary = await startFakeWire({ setName: 'rs0', announce: () => [`127.0.0.1:${member.port}`, 'member-2.internal:27017'] });
  });
  afterEach(async () => {
    await primary.close();
    await member.close();
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a member the server announces is never dialled', async () => {
    const dialer = new LoopbackDialer(true);
    const session = await new MongoSource({ plainForTests: true, dns: noDns() }).open(creds(`mongodb://127.0.0.1:${primary.port}/`), dialer);
    try {
      // Long enough for a replica-set client to have started monitoring every announced member.
      await wait(1500);
      expect(primary.connections).toBeGreaterThan(0);
      expect(primary.commands).toContain('hello');
      expect(member.connections).toBe(0);
    } finally {
      await session.close();
    }
  });

  it('negative control: a raw replica-set client does dial the announced member', async () => {
    const client = new MongoClient(`mongodb://127.0.0.1:${primary.port}/?replicaSet=rs0`, {
      serverSelectionTimeoutMS: 3000,
      heartbeatFrequencyMS: 500,
    });
    try {
      await client.connect().catch(() => undefined);
      for (let i = 0; i < 30 && member.connections === 0; i++) await wait(100);
      expect(member.connections).toBeGreaterThan(0);
    } finally {
      await client.close(true).catch(() => undefined);
    }
  });

  it('a name that answers a checked address first and a refused one on the socket lookup is never dialled', async () => {
    const answers = ['127.0.0.1'];
    const asked: string[] = [];
    const dialer = new LoopbackDialer(true, async (host) => {
      asked.push(host);
      const address = answers.length ? answers.shift()! : '10.0.0.1';
      return [{ address, family: 4 }];
    });
    const err = await new MongoSource({ plainForTests: true, dns: noDns(), serverSelectionTimeoutMs: 1500, connectTimeoutMs: 1000 })
      .open(creds(`mongodb://rebind.example.com:${primary.port}/`), dialer)
      .catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('unreachable');
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(primary.connections).toBe(0);
  });

  it('validate: a refused address, a cluster name, and a port that does not speak TLS answer the same text after the same time', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MONGODB: 'on' }));
    const saved = MongoMigrationService.CONNECT_FAILURE_MS;
    MongoMigrationService.CONNECT_FAILURE_MS = 600;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const svc = new MongoMigrationService(
        {} as any,
        { teamMember: { findUnique: async () => ({}) } } as any,
        { append: async () => undefined } as any,
        { setBinding: async () => undefined } as any,
        {} as any,
        { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
      );
      (svc as any).sourceOptions = { dns: noDns(), serverSelectionTimeoutMs: 400, connectTimeoutMs: 300 };
      // Each case brings its own dialer, so the driver runs in this process (mongodb-child.spec covers the child).
      (svc as any).sourceInProcess = true;
      const ask = async (dialer: SafeDialer, connectionString: string) => {
        (svc as any).dialer = dialer;
        const t = Date.now();
        const err = await svc.validate({ teamId: 't1', connectionString, database: 'app' }, `user-${Math.random()}`).catch((e) => e);
        return { ms: Date.now() - t, status: err.getStatus?.(), message: err.message };
      };
      const refused = await ask(dialerAnswering({ 'db.example.com': ['10.0.0.5'] }).dialer, 'mongodb://db.example.com/');
      const cluster = await ask(
        new SafeDialer({ publicDns: { resolve: async () => [], resolveSrv: async () => [], resolveTxt: async () => [] }, denyCidrs: '' }),
        'mongodb+srv://mongo.basefyio-data.svc/',
      );
      const plain = await ask(new LoopbackDialer(false), `mongodb://127.0.0.1:${primary.port}/`);
      for (const r of [refused, cluster, plain]) {
        expect(r).toMatchObject({ status: 400, message: SOURCE_CONNECT_FAILED });
        expect(r.ms).toBeGreaterThanOrEqual(590);
        expect(r.ms).toBeLessThan(1200);
      }
      expect(primary.commands).toEqual([]);
      // The reasons differ in our log only.
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toMatch(/unreachable \(dial:not_allowed\)/);
      expect(logged).toMatch(/unreachable \(srv:name-refused\)/);
    } finally {
      MongoMigrationService.CONNECT_FAILURE_MS = saved;
      warn.mockRestore();
      setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    }
  });

  it('TLS is not optional: a server that does not speak it is never sent a command', async () => {
    const dialer = new LoopbackDialer(false);
    const err = await new MongoSource({ dns: noDns(), serverSelectionTimeoutMs: 1500, connectTimeoutMs: 1000 })
      .open(creds(`mongodb://127.0.0.1:${primary.port}/`), dialer)
      .catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(primary.commands).toEqual([]);
  });
});

describe('fixed messages, never server text', () => {
  it.each([
    [{ code: 18, codeName: 'AuthenticationFailed', message: `Authentication failed for ${PASSWORD}` }, 'auth_failed'],
    [{ code: 13, codeName: 'Unauthorized', message: 'not authorized on secret_db to execute command' }, 'auth_failed'],
    [{ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 93.184.216.34:27017' }, 'unreachable'],
    [{ code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' }, 'unreachable'],
    [{ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' }, 'unreachable'],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: "Hostname/IP does not match certificate's altnames" }, 'unreachable'],
    [{ code: 8000, message: `bad auth : ${PASSWORD} secret_db` }, 'unreachable'],
  ])('%p reads as %s', (raw, code) => {
    const e = classifyMongoError(Object.assign(new Error(raw.message), raw));
    expect(e.code).toBe(code);
    expect(e.message).toBe(MONGO_ERROR_MESSAGES[code as keyof typeof MONGO_ERROR_MESSAGES]);
    expect(e.message).not.toContain(PASSWORD);
    expect(e.message).not.toMatch(/secret_db|93\.184/);
  });

  it('finds the cause inside a server-selection error', () => {
    const inner = Object.assign(new Error('self-signed certificate'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' });
    const outer = Object.assign(new Error('Server selection timed out'), {
      reason: { servers: new Map([['h:1', { error: Object.assign(new Error('x'), { cause: inner }) }]]) },
    });
    const e = classifyMongoError(outer);
    expect(e.code).toBe('unreachable');
    expect(e.message).toBe(SOURCE_CONNECT_FAILED);
    expect(connectFailureReason(e)).toBe('tls');
  });

  it('one text and one code for every failure before sign-in; the reason only for our log', () => {
    const answers = [
      new SafeDialError('not_allowed', 'refused'),
      new SafeDialError('unresolvable', 'no name'),
      new SafeDialError('bad_port', 'port'),
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
      Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
      Object.assign(new Error('wrong version number'), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' }),
    ].map((e) => classifyMongoError(e));
    expect(new Set(answers.map((a) => `${a.code}|${a.message}`))).toEqual(new Set([`unreachable|${SOURCE_CONNECT_FAILED}`]));
    expect(answers.map((a) => connectFailureReason(a))).toEqual([
      'dial:not_allowed',
      'dial:unresolvable',
      'dial:bad_port',
      'network',
      'network',
      'network',
      'tls',
      'tls',
    ]);
  });
});

describe('no password in errors or logs', () => {
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MONGODB: 'on' })));
  afterAll(() => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    warn.mockRestore();
    error.mockRestore();
    log.mockRestore();
  });
  beforeEach(() => {
    warn.mockClear();
    error.mockClear();
  });

  function service(open: () => Promise<never>) {
    const activity = { append: jest.fn(async () => undefined) };
    const svc = new MongoMigrationService(
      {} as any,
      { teamMember: { findUnique: async () => ({}) } } as any,
      activity as any,
      { setBinding: async () => undefined } as any,
      {} as any,
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
    );
    (svc as any).openSession = open;
    return { svc, activity };
  }

  const serverError = () =>
    Object.assign(new Error(`Authentication failed. user "reader" password=${PASSWORD} from server`), { code: 18, codeName: 'AuthenticationFailed' });

  it('validate answers with the fixed message and logs only a redacted line', async () => {
    const { svc } = service(async () => {
      throw classifyMongoError(serverError());
    });
    const err = await svc
      .validate({ teamId: 't1', connectionString: `mongodb://reader:${encodeURIComponent(PASSWORD)}@db.example.com/`, database: 'app' }, 'user-1')
      .catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toBe(MONGO_ERROR_MESSAGES.auth_failed);
    expect(JSON.stringify([...warn.mock.calls, ...error.mock.calls])).not.toContain(PASSWORD);
  });

  it('a raw driver error that escapes classification is still answered and logged without the password', async () => {
    const { svc } = service(async () => {
      throw serverError();
    });
    const err = await svc
      .validate({ teamId: 't1', connectionString: `mongodb://reader:${encodeURIComponent(PASSWORD)}@db.example.com/`, database: 'app' }, 'user-1')
      .catch((e) => e);
    expect(err.message).not.toContain(PASSWORD);
    expect(err.message).not.toContain('from server');
    expect(JSON.stringify([...warn.mock.calls, ...error.mock.calls])).not.toContain(PASSWORD);
  });

  it('a failed job: reason, activity entry and logs carry no password, and the credentials are cleared', async () => {
    const { svc, activity } = service(async () => {
      throw serverError();
    });
    (svc as any).prisma.project = { findUnique: async () => ({ id: 'p1', status: 'PROVISIONING' }) };
    const c = creds(`mongodb://reader:${encodeURIComponent(PASSWORD)}@db.example.com/`);
    const data: MongoJobData = {
      kind: 'mongodb', projectId: 'p1', projectName: 'app', userId: 'u1', teamId: 't1',
      sourceLabel: 'reader@db.example.com:27017/app',
      source: encryptRequired(serializeMongoCredentials(c)),
      dbHost: 'postgres', dbPort: 5432, dbUser: 'p', dbPassword: encryptRequired('project-db-pass'), dbName: 'p',
      preserveProjectOnCancel: false,
      proposal: { version: 1, source: 'mongodb', units: [{ source: 'users', target: 'users' }], skipped: [], gaps: [], createdAt: null },
      maxSourceBytes: null, lockToken: 'tok',
    };
    const job: any = {
      id: '9', name: MONGODB_JOB_NAME, data,
      updateProgress: jest.fn(async () => undefined),
      updateData: jest.fn(async (x: any) => (job.data = x)),
      getState: async () => 'active',
    };
    const err = await svc.process(job, () => false).catch((e) => e);
    // An unclassified driver error reads as the fixed "could not connect" text.
    expect(err.message).toBe(MONGO_ERROR_MESSAGES.unreachable);
    const written = JSON.stringify([err.message, activity.append.mock.calls, job.updateProgress.mock.calls, warn.mock.calls, error.mock.calls]);
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain('project-db-pass');
    expect(job.data.source).toBe('');
    expect(job.data.dbPassword).toBe('');
  });
});

describe('the database listing (a validate without a database)', () => {
  /** Everything a listing may send: the driver's handshake and session upkeep, buildInfo, and listDatabases. */
  const ALLOWED = new Set(['hello', 'isMaster', 'ismaster', 'buildInfo', 'buildinfo', 'listDatabases', 'endSessions', 'ping']);
  const DATABASES = [
    { name: 'admin', sizeOnDisk: 40960 },
    { name: 'config', sizeOnDisk: 12288 },
    { name: 'local', sizeOnDisk: 8192 },
    { name: 'shop', sizeOnDisk: 734003200 },
    { name: 'crm', sizeOnDisk: 1024 },
  ];
  const noDatabase = (port: number) => mongoCredentialsFromInput({ connectionString: `mongodb://127.0.0.1:${port}/` }, { allowNoDatabase: true });
  let wire: FakeWire;
  afterEach(async () => wire?.close());

  it('a session opened without a database reads the list on admin through the dialer, with read commands only', async () => {
    wire = await startFakeWire({ databases: DATABASES });
    const dialer = new LoopbackDialer(true);
    const session = await new MongoSource({ plainForTests: true, dns: noDns() }).open(noDatabase(wire.port), dialer);
    try {
      const got = await session.databases();
      expect(got.databases.map((d) => d.name)).toEqual(['shop', 'crm']);
      expect(got.databases[0].sizeOnDisk).toBe(734003200);
    } finally {
      await session.close();
    }
    expect(dialer.checks).toBeGreaterThan(0);
    expect(wire.commands.filter((c) => !ALLOWED.has(c))).toEqual([]);
    const listing = wire.received.filter((c) => 'listDatabases' in c);
    expect(listing).toEqual([expect.objectContaining({ listDatabases: 1, nameOnly: false, authorizedDatabases: true, $db: 'admin' })]);
  });

  it('a login whose sizes are refused gets the names alone', async () => {
    wire = await startFakeWire({ databases: DATABASES, namesOnly: true });
    const session = await new MongoSource({ plainForTests: true, dns: noDns() }).open(noDatabase(wire.port), new LoopbackDialer(true));
    try {
      const got = await session.databases();
      expect(got.databases).toEqual([{ name: 'shop', sizeOnDisk: null }, { name: 'crm', sizeOnDisk: null }]);
    } finally {
      await session.close();
    }
    expect(wire.received.filter((c) => 'listDatabases' in c).map((c) => c.nameOnly)).toEqual([false, true]);
    expect(wire.commands.filter((c) => !ALLOWED.has(c))).toEqual([]);
  });

  it('validate without a database answers the list, never reads a collection, and never echoes the password', async () => {
    wire = await startFakeWire({ databases: DATABASES });
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MONGODB: 'on' }));
    try {
      const svc = new MongoMigrationService(
        {} as any,
        { teamMember: { findUnique: async () => ({}) } } as any,
        { append: async () => undefined } as any,
        { setBinding: async () => undefined } as any,
        {} as any,
        { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
      );
      const dialer = new LoopbackDialer(true);
      (svc as any).sourceOptions = { dns: noDns(), plainForTests: true };
      (svc as any).sourceInProcess = true;
      (svc as any).dialer = dialer;
      const res: any = await svc.validate({ teamId: 't1', connectionString: `mongodb://127.0.0.1:${wire.port}/` }, 'user-list');
      expect(res).toMatchObject({
        valid: true,
        chooseDatabase: true,
        host: `127.0.0.1:${wire.port}`,
        version: 'MongoDB 7.0.99',
        databases: [
          { name: 'crm', sizeBytes: 1024 },
          { name: 'shop', sizeBytes: 734003200 },
        ],
        databaseLimit: 200,
        moreDatabases: false,
      });
      expect(res.collections).toBeUndefined();
      expect(res.proposal).toBeUndefined();
      expect(dialer.checks).toBeGreaterThan(0);
      expect(wire.commands.filter((c) => !ALLOWED.has(c))).toEqual([]);
    } finally {
      setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    }
  });
});
