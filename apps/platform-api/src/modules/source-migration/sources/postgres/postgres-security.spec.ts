/**
 * Security of the PostgreSQL source (plan: migration-sources, section 3): every connection goes through the safe
 * dialer, refused addresses are never dialled, and no password or server text reaches a user-facing message or a
 * log line. The rebinding case with a live server is in postgres-migration.pg.spec.ts.
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 7).toString('base64');

import { Logger } from '@nestjs/common';
import { Socket } from 'net';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { SafeDialError, SafeDialer } from '../../net/safe-dial';
import { SOURCE_CONNECT_FAILED } from '../../net/connect-failure';
import { SourceError } from '../../source';
import { encryptRequired } from '../../../../common/crypto/field-crypto';
import { credentialsFromInput, serializeCredentials } from './postgres-credentials';
import { classifyPostgresError, POSTGRES_ERROR_MESSAGES, PostgresSession } from './postgres-source';
import { POSTGRES_JOB_NAME, PostgresMigrationService, type PostgresJobData } from './postgres-migration.service';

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

describe('the source is only dialled at checked public addresses', () => {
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
    ['IPv6 metadata (ULA)', 'fd00:ec2::254'],
    ['IPv6 link-local', 'fe80::1'],
    ['our own address (MIGRATION_DENY_CIDRS)', '203.0.113.9'],
    ['unspecified', '0.0.0.0'],
  ])('refuses a name answering with a %s address, before any socket is opened', async (_what, address) => {
    const { dialer, calls } = dialerAnswering({ 'db.example.com': [address] });
    const creds = credentialsFromInput({ host: 'db.example.com', user: 'u', password: PASSWORD, database: 'd' });
    const err = await PostgresSession.open(creds, dialer).catch((e) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('unreachable');
    expect(err.message).toBe(POSTGRES_ERROR_MESSAGES.not_allowed);
    expect(calls).toEqual(['db.example.com']);
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it.each([['localhost'], ['127.0.0.1'], ['10.0.0.8'], ['169.254.169.254'], ['metadata.google.internal'], ['db.local'], ['postgres']])(
    'refuses the host %s typed directly, without a lookup',
    async (host) => {
      const { dialer, calls } = dialerAnswering({});
      const creds = credentialsFromInput({ host, user: 'u', password: PASSWORD, database: 'd' });
      const err = await PostgresSession.open(creds, dialer).catch((e) => e);
      expect(err.code).toBe('unreachable');
      expect(calls).toEqual([]);
      expect(connectSpy).not.toHaveBeenCalled();
    },
  );

  it('refuses a name when any of its answers is private, not only the first', async () => {
    const { dialer } = dialerAnswering({ 'db.example.com': ['93.184.216.34', '10.0.0.1'] });
    const creds = credentialsFromInput({ host: 'db.example.com', user: 'u', password: PASSWORD, database: 'd' });
    await expect(PostgresSession.open(creds, dialer)).rejects.toMatchObject({ code: 'unreachable', message: POSTGRES_ERROR_MESSAGES.unreachable });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('refuses the infrastructure ports even on a public address', async () => {
    const { dialer } = dialerAnswering({ 'db.example.com': ['93.184.216.34'] });
    for (const port of [2375, 2379, 6443, 10250, 22, 80]) {
      // The credential parser refuses these ports first (#630); build the credentials with an allowed port and
      // override it so the dialer's own check stays covered.
      const creds = { ...credentialsFromInput({ host: 'db.example.com', port: 5432, user: 'u', password: PASSWORD, database: 'd' }), port };
      await expect(PostgresSession.open(creds, dialer)).rejects.toMatchObject({ code: 'unreachable', message: POSTGRES_ERROR_MESSAGES.unreachable });
    }
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('asks for verified TLS with the name as server name on every pool (never plain)', () => {
    const { dialer } = dialerAnswering({});
    const cfg = dialer.pgPoolConfig({ host: 'db.example.com', port: 5432 }, {});
    expect(cfg.ssl).toMatchObject({ servername: 'db.example.com', rejectUnauthorized: true });
    expect(cfg.Client).toBeDefined();
  });
});

describe('fixed messages, never server text', () => {
  it.each([
    [{ code: '28P01', message: `password authentication failed for user "u" (${PASSWORD})` }, 'auth_failed'],
    [{ code: '3D000', message: 'database "secret_db" does not exist' }, 'auth_failed'],
    [{ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 93.184.216.34:5432' }, 'unreachable'],
    [{ code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' }, 'unreachable'],
    [{ message: 'Connection terminated due to connection timeout' }, 'unreachable'],
    [{ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' }, 'unreachable'],
    [{ message: 'The server does not support SSL connections' }, 'unreachable'],
    [{ code: 'XX000', message: `FATAL: pg_hba.conf rejects host ${PASSWORD}` }, 'unreachable'],
  ])('%p reads as %s', (raw, code) => {
    const e = classifyPostgresError(Object.assign(new Error(raw.message), raw));
    expect(e.code).toBe(code);
    expect(e.message).toBe(POSTGRES_ERROR_MESSAGES[code as keyof typeof POSTGRES_ERROR_MESSAGES]);
    expect(e.message).not.toContain(PASSWORD);
    expect(e.message).not.toMatch(/pg_hba|secret_db|93\.184/);
  });

  it('every failure before sign-in reads the same: refused address, unresolvable name, any TLS failure', () => {
    const all = [
      new SafeDialError('not_allowed', 'x'),
      new SafeDialError('unresolvable', 'x'),
      new SafeDialError('bad_port', 'x'),
      Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
      new Error('The server does not support SSL connections'),
      Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
    ].map((e) => classifyPostgresError(e));
    expect(new Set(all.map((e) => `${e.code}|${e.message}`))).toEqual(new Set([`unreachable|${SOURCE_CONNECT_FAILED}`]));
  });

  it('refused and timed-out connections read the same (no port mapping by message)', () => {
    const a = classifyPostgresError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }));
    const b = classifyPostgresError(Object.assign(new Error('y'), { code: 'ETIMEDOUT' }));
    expect(a.message).toBe(b.message);
    expect(a.code).toBe(b.code);
  });
});

describe('no password in errors or logs', () => {
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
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
    const svc = new PostgresMigrationService(
      {} as any,
      { teamMember: { findUnique: async () => ({}) } } as any,
      activity as any,
      {} as any,
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
    );
    (svc as any).openSession = open;
    return { svc, activity };
  }

  const serverError = () =>
    Object.assign(new Error(`password authentication failed for user "reader" password=${PASSWORD} FATAL from server`), { code: '28P01' });

  it('validate answers with the fixed message and logs only a redacted line', async () => {
    const { svc } = service(async () => {
      throw classifyPostgresError(serverError());
    });
    const err = await svc
      .validate({ teamId: 't1', host: 'db.example.com', user: 'reader', password: PASSWORD, database: 'd' }, 'user-1')
      .catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toBe(POSTGRES_ERROR_MESSAGES.auth_failed);
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain(PASSWORD);
  });

  it('a raw driver error that escapes classification is still logged without the password', async () => {
    const { svc } = service(async () => {
      throw serverError();
    });
    const err = await svc
      .validate({ teamId: 't1', connectionString: `postgresql://reader:${encodeURIComponent(PASSWORD)}@db.example.com/d` }, 'user-1')
      .catch((e) => e);
    expect(err.message).not.toContain(PASSWORD);
    expect(err.message).not.toContain('FATAL');
    expect(JSON.stringify([...warn.mock.calls, ...error.mock.calls])).not.toContain(PASSWORD);
  });

  it('a failed job: reason, activity entry and logs carry no password, and the credentials are cleared', async () => {
    const { svc, activity } = service(async () => {
      throw serverError();
    });
    const creds = credentialsFromInput({ host: 'db.example.com', user: 'reader', password: PASSWORD, database: 'd' });
    const data: PostgresJobData = {
      kind: 'postgres', projectId: 'p1', projectName: 'app', userId: 'u1', teamId: 't1',
      sourceLabel: 'reader@db.example.com:5432/d',
      source: encryptRequired(serializeCredentials(creds)),
      dbHost: 'postgres', dbPort: 5432, dbUser: 'p', dbPassword: encryptRequired('project-db-pass'), dbName: 'p',
      preserveProjectOnCancel: false, includeIndexes: true, includeForeignKeys: true, maxSourceBytes: null, lockToken: 'tok',
    };
    const job: any = {
      id: '9', name: POSTGRES_JOB_NAME, data,
      updateProgress: jest.fn(async () => undefined),
      updateData: jest.fn(async (x: any) => (job.data = x)),
      getState: async () => 'active',
    };
    const err = await svc.process(job, () => false).catch((e) => e);
    expect(err.message).toBe(POSTGRES_ERROR_MESSAGES.unreachable);
    const written = JSON.stringify([err.message, activity.append.mock.calls, job.updateProgress.mock.calls, warn.mock.calls, error.mock.calls]);
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain('project-db-pass');
    expect(job.data.source).toBe('');
    expect(job.data.dbPassword).toBe('');
  });
});

describe('one answer, after one time, for every failure before sign-in', () => {
  beforeAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' })));
  afterAll(() => setMigrationFeatureGate(new EnvMigrationFeatureGate({})));

  it('a refused address and an unresolvable name answer the same text after the same time', async () => {
    const saved = PostgresMigrationService.CONNECT_FAILURE_MS;
    PostgresMigrationService.CONNECT_FAILURE_MS = 400;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const svc = new PostgresMigrationService(
        {} as any,
        { teamMember: { findUnique: async () => ({}) } } as any,
        { append: async () => undefined } as any,
        {} as any,
        { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
      );
      const ask = async (host: string) => {
        (svc as any).dialer = dialerAnswering({ 'private.example.com': ['10.1.2.3'] }).dialer;
        const t = Date.now();
        const err = await svc.validate({ teamId: 't1', host, user: 'reader', password: PASSWORD, database: 'd' }, `u-${host}`).catch((e) => e);
        return { ms: Date.now() - t, status: err.getStatus?.(), message: err.message };
      };
      for (const r of [await ask('private.example.com'), await ask('missing.example.com')]) {
        expect(r).toMatchObject({ status: 400, message: SOURCE_CONNECT_FAILED });
        expect(r.ms).toBeGreaterThanOrEqual(390);
        expect(r.ms).toBeLessThan(900);
      }
      // The PostgreSQL source asks the public resolver too.
      expect((new PostgresMigrationService({} as any, {} as any, {} as any, {} as any) as any).sourceDialer.recordDns()).not.toBeNull();
    } finally {
      PostgresMigrationService.CONNECT_FAILURE_MS = saved;
      warn.mockRestore();
    }
  });
});
