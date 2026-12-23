/**
 * Security of the MySQL source (plan: migration-sources, section 3), against a fake server that speaks the wire
 * protocol: every connection goes through the safe dialer, a server without TLS is refused before the login is
 * sent, what a server sends is metered before and after sign-in, a LOCAL INFILE request opens no file, every
 * statement the session sends only reads, and no password or server text reaches a user-facing message or a log.
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 7).toString('base64');

import { Logger } from '@nestjs/common';
import { Socket } from 'net';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { credentialsFromInput } from './mysql-credentials';
import { MYSQL_ERROR_MESSAGES, MysqlSession, SOURCE_SENT_TOO_MUCH } from './mysql-source';
import { MysqlMigrationService } from './mysql-migration.service';
import { catalogAnswer, MysqlLoopbackDialer, quietMysql2Warnings, startFakeMysql, type FakeDatabase, type FakeMysql } from './fake-mysql.testing-spec';

const PASSWORD = 'Canary-Pa55word!';

/** The tables listing (the query that ends in LIMIT), whatever its line breaks. */
const isTablesListing = (sql: string) => /information_schema\.TABLES WHERE .* LIMIT \d+$/.test(sql.replace(/\s+/g, ' ').trim());

const DB: FakeDatabase = {
  name: 'shop',
  tables: [{ name: 'items', columns: [{ name: 'id', columnType: 'int', nullable: false }], indexes: [], data: [['1'], ['2']] }],
};

let quiet: jest.SpyInstance;
beforeAll(() => {
  quiet = quietMysql2Warnings();
});
afterAll(() => quiet.mockRestore());

function creds(port: number, over: Record<string, unknown> = {}, allowNoDatabase = false) {
  return credentialsFromInput({ host: 'db.example.com', port, user: 'reader', password: PASSWORD, database: 'shop', ...over }, { allowNoDatabase });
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
      const err = await MysqlSession.open(creds(3306), dialer).catch((e) => e);
      expect(err).toBeInstanceOf(SourceError);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(calls).toEqual(['db.example.com']);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it.each([['localhost'], ['10.0.0.8'], ['169.254.169.254'], ['metadata.google.internal'], ['mysql'], ['db.svc.cluster.local']])(
    'refuses the host %s typed directly, without a lookup',
    async (host) => {
      const calls: string[] = [];
      const dialer = new SafeDialer({ denyCidrs: '', warn: () => undefined, resolve: async (h) => (calls.push(h), []) });
      const err = await MysqlSession.open(credentialsFromInput({ host, user: 'u', password: PASSWORD, database: 'd' }), dialer).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
      expect(calls).toEqual([]);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it('refuses the ports the dialer never dials', async () => {
    const dialer = new MysqlLoopbackDialer(true);
    for (const port of [22, 80, 2375, 6443, 10250]) {
      const err = await MysqlSession.open({ ...creds(3306), port }, dialer).catch((e) => e);
      expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    }
  });
});

describe('against a server that speaks the protocol', () => {
  let server: FakeMysql | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it('a server that does not offer TLS is refused before the user name and password are sent', async () => {
    server = await startFakeMysql({ answer: (sql) => catalogAnswer(DB, sql) });
    const err = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(false)).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('unreachable');
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect((err as { reason?: string }).reason).toBe('tls');
    expect(server.logins).toEqual([]);
    expect(server.queries).toEqual([]);
  });

  it('a refused login reads as the fixed message, never server text', async () => {
    server = await startFakeMysql({ refuse: { code: 1045, message: `Access denied for user 'reader' (using password: ${PASSWORD})` }, answer: () => ({ ok: true }) });
    const err = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true)).catch((e) => e);
    expect(err.code).toBe('auth_failed');
    expect(err.message).toBe(MYSQL_ERROR_MESSAGES.auth_failed);
    expect(err.message).not.toContain(PASSWORD);
  });

  it('a greeting larger than the sign-in budget ends the connection as the single connect failure', async () => {
    const huge = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0x00]), Buffer.alloc(0xffffff, 0x41), Buffer.from([0x10, 0x00, 0x00, 0x01]), Buffer.alloc(16)]);
    server = await startFakeMysql({ greeting: huge, answer: () => ({ ok: true }) });
    const err = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true), { limits: { handshakeBytes: 32 * 1024 } }).catch((e) => e);
    expect(err.message).toBe(SOURCE_CONNECT_FAILED);
    expect((err as { reason?: string }).reason).toBe('wire:too-large:before-sign-in');
  });

  it('a catalogue answer above the limit ends the connection with the fixed message', async () => {
    server = await startFakeMysql({
      answer: (sql) =>
        isTablesListing(sql)
          ? { raw: Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0x01]), Buffer.alloc(3 * 1024 * 1024, 0x41)]) }
          : catalogAnswer(DB, sql),
    });
    const session = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true), { limits: { maxResponseBytes: 1024 * 1024 } });
    const err = await session.tables().catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
    await session.close();
  });

  it.each([[1, []], [2, ['items']]])('foreign keys refused %i time(s): the tables whose keys stay unread are %j', async (times, unread) => {
    let refused = 0;
    const db: FakeDatabase = {
      name: 'shop',
      tables: [
        { ...DB.tables[0], fks: [{ name: 'fk_parent', cols: ['id'], refTable: 'items', refCols: ['id'] }] },
      ],
    };
    server = await startFakeMysql({
      answer: (sql) =>
        sql.includes('REFERENTIAL_CONSTRAINTS') && sql.includes('UPDATE_RULE') && refused++ < times
          ? { error: { code: 1205, message: 'Lock wait timeout exceeded' } }
          : catalogAnswer(db, sql),
    });
    const session = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true));
    const [items] = await session.catalog(['items']);
    expect(session.foreignKeysUnread).toEqual(unread);
    expect(items.columns).toHaveLength(1);
    expect(items.foreignKeys).toHaveLength(unread.length ? 0 : 1);
    await session.close();
  });

  it('a query the server never answers is ended by our own timer', async () => {
    server = await startFakeMysql({ answer: (sql) => (sql.includes('SUM(DATA_LENGTH') ? { hang: true } : catalogAnswer(DB, sql)) });
    const session = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true), { limits: { queryTimeoutMs: 300 } });
    const summary = await session.summary();
    // The size is unknown; the session reconnects for what follows.
    expect(summary.bytes).toBeNull();
    await session.close();
  });

  it('a LOCAL INFILE request opens no file and sends no file bytes', async () => {
    server = await startFakeMysql({ answer: (sql) => (isTablesListing(sql) ? { infile: __filename } : catalogAnswer(DB, sql)) });
    const session = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true));
    const err = await session.tables().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    // What the server received in answer to its file request: nothing of this file.
    expect(server.infileReplies.length).toBeGreaterThan(0);
    for (const reply of server.infileReplies) expect(reply.toString('utf8')).not.toContain('LOCAL INFILE request opens no file');
    await session.close();
  });

  it('every statement a session sends only reads, inside a READ ONLY transaction', async () => {
    server = await startFakeMysql({ answer: (sql) => catalogAnswer(DB, sql) });
    const session = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true));
    await session.summary();
    await session.notMigrated();
    await session.catalog(['items']);
    await session.count('items');
    await session.close();
    const q = server.queries;
    expect(q).toContain('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    for (const raw of q) {
      // One line, string literals emptied: what is left is the statement's own words.
      const s = raw.replace(/\s+/g, ' ').trim().replace(/'[^']*'/g, "''");
      expect(s).toMatch(/^(?:SELECT |SET SESSION (?:time_zone|net_write_timeout|TRANSACTION)|START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY$|ROLLBACK$)/);
      expect(s).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|LOAD|OUTFILE|DUMPFILE)\b/i);
    }
    // The login named the database and the user; the password travelled only as the server's auth token.
    expect(server.logins[0]).toMatchObject({ user: 'reader', database: 'shop' });
    expect(server.logins[0].authToken.toString('utf8')).not.toContain(PASSWORD);
  });

  it('a server older than MySQL 5.7 is refused with the fixed message', async () => {
    server = await startFakeMysql({ answer: (sql) => catalogAnswer({ ...DB, version: '5.6.51' }, sql) });
    const err = await MysqlSession.open(creds(server.port), new MysqlLoopbackDialer(true)).catch((e) => e);
    expect(err.code).toBe('not_supported');
    expect(err.message).toMatch(/MySQL 5\.7 or newer/);
  });
});

describe('the database list (a validate without a database)', () => {
  let server: FakeMysql | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  const listing = (sql: string) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA')) {
      return { columns: [{ name: 'name' }], rows: [['shop'], ['crm']] };
    }
    if (s.includes('GROUP BY TABLE_SCHEMA')) return { columns: [{ name: 'name' }, { name: 'bytes' }], rows: [['shop', '32768']] };
    return catalogAnswer(DB, sql);
  };

  it('signs in without a database through the dialer and sends only reads; the server schemas are filtered in SQL', async () => {
    server = await startFakeMysql({ answer: listing });
    const dial = new MysqlLoopbackDialer(true);
    const session = await MysqlSession.open(creds(server.port, { database: undefined }, true), dial);
    const got = await session.databases();
    await session.close();
    expect(dial.checks).toBeGreaterThanOrEqual(1);
    expect(got).toEqual({ rows: [{ name: 'shop', bytes: '32768' }, { name: 'crm', bytes: 0 }], more: false });
    expect(server.logins[0]).toMatchObject({ user: 'reader' });
    expect(server.logins[0].database ?? '').toBe('');
    const q = server.queries.map((raw) => raw.replace(/\s+/g, ' ').trim());
    const list = q.find((s) => s.includes('information_schema.SCHEMATA'))!;
    expect(list).toMatch(/NOT IN \(CONVERT\(X'6d7973716c' USING utf8mb4\), CONVERT\(X'[0-9a-f]+' USING utf8mb4\), CONVERT\(X'[0-9a-f]+' USING utf8mb4\), CONVERT\(X'737973' USING utf8mb4\)\)/);
    expect(list).toMatch(/LIMIT 201$/);
    for (const raw of q) {
      const s = raw.replace(/'[^']*'/g, "''");
      expect(s).toMatch(/^(?:SELECT |SET SESSION (?:time_zone|net_write_timeout|TRANSACTION)|START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY$|ROLLBACK$)/);
      expect(s).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|LOAD|OUTFILE|DUMPFILE|USE)\b/i);
    }
  });

  it('a size read the server never answers leaves the names (our own short timer)', async () => {
    server = await startFakeMysql({ answer: (sql) => (sql.includes('GROUP BY TABLE_SCHEMA') ? { hang: true } : listing(sql)) });
    const prev = MysqlSession.DATABASE_SIZES_TIMEOUT_MS;
    MysqlSession.DATABASE_SIZES_TIMEOUT_MS = 300;
    try {
      const session = await MysqlSession.open(creds(server.port, { database: undefined }, true), new MysqlLoopbackDialer(true));
      expect(await session.databases()).toEqual({ rows: [{ name: 'shop', bytes: null }, { name: 'crm', bytes: null }], more: false });
      await session.close();
    } finally {
      MysqlSession.DATABASE_SIZES_TIMEOUT_MS = prev;
    }
  });

  it('a list answer above the response limit ends with the fixed message', async () => {
    server = await startFakeMysql({
      answer: (sql) =>
        sql.includes('information_schema.SCHEMATA') ? { raw: Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0x01]), Buffer.alloc(3 * 1024 * 1024, 0x41)]) } : listing(sql),
    });
    const session = await MysqlSession.open(creds(server.port, { database: undefined }, true), new MysqlLoopbackDialer(true), { limits: { maxResponseBytes: 1024 * 1024 } });
    const err = await session.databases().catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toBe(SOURCE_SENT_TOO_MUCH);
    await session.close();
  });
});

describe('no password in a message or a log line', () => {
  afterEach(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('a validate that fails logs the code and reason, never the password', async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MYSQL: 'on' }));
    const server = await startFakeMysql({ refuse: { code: 1045, message: `denied, password ${PASSWORD}` }, answer: () => ({ ok: true }) });
    const lines: string[] = [];
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => void lines.push(String(m)));
    try {
      const svc = new MysqlMigrationService(
        {} as any,
        { teamMember: { findUnique: async () => ({}) }, subscription: { findUnique: async () => null }, plan: { findUnique: async () => null } } as any,
        { append: jest.fn() } as any,
        {} as any,
        { getClient: () => ({ eval: async () => 1 }) } as any,
      );
      (svc as any).dialer = new MysqlLoopbackDialer(true);
      MysqlMigrationService.CONNECT_FAILURE_MS = 50;
      const err = await svc.validate({ teamId: 't1', host: 'db.example.com', port: server.port, user: 'reader', password: PASSWORD, database: 'shop' }, 'u1').catch((e) => e);
      expect(err.getStatus()).toBe(400);
      expect(err.message).toBe(MYSQL_ERROR_MESSAGES.auth_failed);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line).not.toContain(PASSWORD);
    } finally {
      warn.mockRestore();
      await server.close();
    }
  });
});
