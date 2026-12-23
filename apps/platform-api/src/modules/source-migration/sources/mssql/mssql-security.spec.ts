/**
 * Security of the SQL Server source, against a fake server that answers the TDS pre-login: every connection goes
 * through the safe dialer (the driver has no other way to open a socket), a redirect to another host is refused, a
 * server without encryption is refused before the login is sent, what a server sends before sign-in is metered,
 * every catalogue statement only reads, and no password or server text reaches a user-facing message or a log.
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 7).toString('base64');

import { Logger } from '@nestjs/common';
import { Socket } from 'net';
import { ConnectionError, RequestError } from 'tedious';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { SafeDialError, SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { credentialsFromInput } from './mssql-credentials';
import {
  columnsSql,
  DATABASE_SIZES_SQL,
  DATABASES_SQL,
  foreignKeysSql,
  INDEX_SUMMARY_SQL,
  indexesSql,
  notMigratedSql,
  REFERENCES_SQL,
  SIZE_SQL,
  SNAPSHOT_SQL,
  TABLES_SQL,
  VERSION_SQL,
  WRITE_ACCESS_SQL,
} from './mssql-catalog';
import { classifyMssqlError, MSSQL_ERROR_MESSAGES, MssqlSession } from './mssql-source';
import { MssqlMigrationService, sourceRefusal } from './mssql-migration.service';
import { MssqlLoopbackDialer, startFakeTds, TDS, type FakeTds } from './fake-mssql.testing-spec';

const PASSWORD = 'Canary-Pa55word!';

function creds(port: number, over: Record<string, unknown> = {}) {
  return credentialsFromInput({ host: 'sql.example.com', port, user: 'reader', password: PASSWORD, database: 'shop', ...over });
}

describe('the source is only dialled at checked public addresses', () => {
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
      const err = await MssqlSession.open(creds(1433), dialer).catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(calls).toEqual(['sql.example.com']);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it.each([['localhost'], ['10.0.0.8'], ['169.254.169.254'], ['metadata.google.internal'], ['mssql'], ['sql.svc.cluster.local']])(
    'refuses the host %s typed directly, without a lookup',
    async (host) => {
      const calls: string[] = [];
      const dialer = new SafeDialer({ denyCidrs: '', warn: () => undefined, resolve: async (h) => (calls.push(h), []) });
      const err = await MssqlSession.open(credentialsFromInput({ host, user: 'u', password: PASSWORD, database: 'd' }), dialer).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(calls).toEqual([]);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it('refuses the ports the dialer never dials', async () => {
    const dialer = new MssqlLoopbackDialer();
    for (const port of [22, 80, 445, 2375, 6443, 10250]) {
      const err = await MssqlSession.open({ ...creds(1433), port }, dialer).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    }
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a named database', {}],
    ['no database (the list of databases, signed in to master)', { database: undefined }],
  ])('every socket the driver opens comes from the dialer, at the checked address: %s', async (_what, over) => {
    const server = await startFakeTds({ encryption: 2 });
    const dialer = new MssqlLoopbackDialer();
    const tcp = jest.spyOn(dialer, 'connectTcp');
    try {
      await MssqlSession.open(credentialsFromInput({ host: 'sql.example.com', port: server.port, user: 'reader', password: PASSWORD, database: 'shop', ...over }, { allowNoDatabase: true }), dialer).catch(() => undefined);
      expect(tcp).toHaveBeenCalledWith('sql.example.com', server.port);
      expect(dialer.checks).toBe(tcp.mock.calls.length);
      for (const call of connectSpy.mock.calls) {
        // net.connect hands Socket#connect its normalised arguments: [options, callback].
        const first = call[0] as unknown;
        const opts = (Array.isArray(first) ? first[0] : first) as { host?: string };
        expect(opts.host).toBe('127.0.0.1');
      }
    } finally {
      await server.close();
    }
  });
});

describe('the driver connector', () => {
  it('refuses a redirect to another host without dialling it', async () => {
    const dialer = new MssqlLoopbackDialer();
    const tcp = jest.spyOn(dialer, 'connectTcp');
    // The connector as the driver calls it for a routed (redirected) connection.
    const session = Object.create(MssqlSession.prototype) as any;
    Object.assign(session, { creds: creds(1433), dial: dialer, opts: {}, dials: [], socket: null });
    const connector = session.connector(() => ({ attach: () => undefined }));
    const err = await connector({ host: 'attacker.example.net', port: 11000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SafeDialError);
    expect(tcp).not.toHaveBeenCalled();
    expect(classifyMssqlError(err).message).toBe(SOURCE_CONNECT_FAILED);
  });
});

describe('against a server that speaks the pre-login', () => {
  let server: FakeTds | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it.each([[2, 'not supported'], [0, 'off']])('a server whose encryption is %s (%s) is refused before the login is sent', async (encryption) => {
    server = await startFakeTds({ encryption });
    const err = await MssqlSession.open(creds(server.port), new MssqlLoopbackDialer()).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('unreachable');
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect((err as { reason?: string }).reason).toBe('tls:not-offered');
    expect(server.packets).toEqual([TDS.PRELOGIN]);
    expect(server.packets).not.toContain(TDS.LOGIN7);
    expect(server.received().toString('utf8')).not.toContain('reader');
    expect(server.received().toString('utf16le')).not.toContain(PASSWORD);
  });

  it('a pre-login answer larger than the sign-in budget ends the connection as the single connect failure', async () => {
    server = await startFakeTds({ flood: 2 * 1024 * 1024 });
    const err = await MssqlSession.open(creds(server.port), new MssqlLoopbackDialer(), { limits: { handshakeBytes: 32 * 1024 } }).catch((e) => e);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect((err as { reason?: string }).reason).toBe('wire:too-large:before-sign-in');
    expect(server.packets).not.toContain(TDS.LOGIN7);
  });

  it('a server that never answers is the single connect failure', async () => {
    server = await startFakeTds({ silent: true });
    const err = await MssqlSession.open(creds(server.port), new MssqlLoopbackDialer(), { connectTimeoutMs: 400 }).catch((e) => e);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect(server.packets).not.toContain(TDS.LOGIN7);
  }, 15_000);
});

describe('errors as fixed messages', () => {
  it('a refused login is auth_failed, never server text', () => {
    const err = classifyMssqlError(new ConnectionError(`Login failed for user 'reader' (${PASSWORD})`, 'ELOGIN'));
    expect(err.code).toBe('auth_failed');
    expect(err.message).toBe(MSSQL_ERROR_MESSAGES.auth_failed);
  });

  it('TLS and network failures are the one connect failure', () => {
    const tls = classifyMssqlError(new ConnectionError('Failed to connect', 'ESOCKET', { cause: Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }) }));
    expect(tls.message).toBe(SOURCE_CONNECT_FAILED);
    expect((tls as { reason?: string }).reason).toBe('tls');
    const net = classifyMssqlError(new ConnectionError('Failed to connect to sql.example.com:1433', 'ESOCKET', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }));
    expect((net as { reason?: string }).reason).toBe('network:ECONNREFUSED');
    expect(classifyMssqlError(new SafeDialError('not_allowed', 'no')).message).toBe(SOURCE_CONNECT_FAILED);
  });

  it('a statement the source refuses is reported by its number only', () => {
    const e = Object.assign(new RequestError('CLR is not enabled on host secret-host'), { number: 10347 });
    expect(sourceRefusal(e)).toBe(10347);
    expect(sourceRefusal(new Error('x'))).toBeNull();
  });
});

describe('every catalogue statement only reads', () => {
  const all = [
    VERSION_SQL, SNAPSHOT_SQL, SIZE_SQL, WRITE_ACCESS_SQL, TABLES_SQL, INDEX_SUMMARY_SQL, REFERENCES_SQL, DATABASES_SQL, DATABASE_SIZES_SQL,
    columnsSql([1, 2]), indexesSql([3]), foreignKeysSql([4]),
    ...notMigratedSql().flatMap((q) => [q.names, q.count]),
  ];
  it.each(all.map((s) => [s.slice(0, 60).replace(/\s+/g, ' ')]))('%s…', (head) => {
    const sql = all.find((s) => s.slice(0, 60).replace(/\s+/g, ' ') === head)!;
    const s = sql.replace(/\s+/g, ' ').trim().replace(/N?'[^']*'/g, "''");
    expect(s).toMatch(/^SELECT /);
    expect(s).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|EXEC|EXECUTE|MERGE|TRUNCATE|INTO|OPENROWSET|OPENQUERY|xp_\w+|sp_\w+)\b/i);
    expect(s).not.toContain(';');
  });

  it('the database list offers only online databases this login may open, never the server\'s own, one row past the cap', () => {
    const s = DATABASES_SQL.replace(/\s+/g, ' ');
    expect(s).toMatch(/^SELECT TOP \(201\) d\.name AS name FROM sys\.databases d /);
    expect(s).toContain('d.state = 0');
    expect(s).toContain("d.name NOT IN (N'master', N'tempdb', N'model', N'msdb')");
    expect(s).toContain('HAS_DBACCESS(d.name) = 1');
  });

  it('a table is named only by its integer object id in a catalogue query', () => {
    expect(() => columnsSql([1.5])).toThrow();
    expect(() => indexesSql([Number('1; DROP TABLE x') as number])).toThrow();
    expect(() => foreignKeysSql([])).toThrow();
  });
});

describe('no password in a message or a log line', () => {
  afterEach(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('a validate that fails logs the code and reason, never the password', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MSSQL: 'on' }));
    const server = await startFakeTds({ encryption: 2 });
    const lines: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void lines.push(String(m)));
    try {
      const svc = new MssqlMigrationService(
        {} as any,
        { teamMember: { findUnique: async () => ({}) }, subscription: { findUnique: async () => null }, plan: { findUnique: async () => null } } as any,
        { append: jest.fn() } as any,
        {} as any,
        { getClient: () => ({ eval: async () => 1 }) } as any,
      );
      (svc as any).dialer = new MssqlLoopbackDialer();
      MssqlMigrationService.CONNECT_FAILURE_MS = 50;
      const err = await svc.validate({ teamId: 't1', host: 'sql.example.com', port: server.port, user: 'reader', password: PASSWORD, database: 'shop' }, 'u1').catch((e) => e);
      expect(err.getStatus()).toBe(400);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line).not.toContain(PASSWORD);
    } finally {
      warn.mockRestore();
      await server.close();
    }
  });
});

describe('foreign keys the server does not list', () => {
  it.each([[1, []], [2, ['items']]])('refused %i time(s): the tables whose keys stay unread are %j', async (times, unread) => {
    // The fake server stops at the pre-login, so the session's own query method is answered here.
    const session = Object.create(MssqlSession.prototype) as any;
    let asked = 0;
    session.foreignKeysUnread = [];
    session.tableInfo = new Map([['items', { objectId: 7, sourceSchema: 'dbo', sourceName: 'items', rows: 2, bytes: 1 }]]);
    session.byId = new Map([[7, session.tableInfo.get('items')]]);
    session.tables = async () => [];
    session.run = async (sql: string) => {
      if (sql.includes('sys.foreign_keys') && asked++ < times) throw new Error('timeout');
      return [];
    };
    const [items] = await session.catalog(['items']);
    expect(items.name).toBe('items');
    expect(asked).toBe(2);
    expect(session.foreignKeysUnread).toEqual(unread);
  });
});
