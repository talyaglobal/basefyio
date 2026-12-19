process.env.PGBOUNCER_ADMIN_PASSWORD = 'adm';
process.env.DB_CRED_ENC_KEY = Buffer.alloc(32, 3).toString('base64');
jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({ connect: jest.fn().mockRejectedValue(new Error('no pooler')), end: jest.fn().mockResolvedValue(undefined) })),
}));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { mkdtempSync, readFileSync, readdirSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { encryptRequired, resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';
import { PgBouncerService } from './pgbouncer.service';

const SUFFIX = 'db.example.test';
const P1 = '11111111-1111-4111-8111-111111111111';
const LEAF = '-----BEGIN CERTIFICATE-----\nLEAF\n-----END CERTIFICATE-----\n';
const LEAF_KEY = '-----BEGIN ' + 'PRIVATE KEY-----\nLEAFKEY\n-----END PRIVATE KEY-----\n';

beforeAll(() => resetFieldCryptoKeyCacheForTests());
beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

function project() {
  return {
    id: P1,
    dbName: 'kb_one',
    dbUser: 'kb_user_one',
    dbPassword: 'pw',
    dbReadonlyUser: 'kb_user_one_readonly',
    dbReadonlyPassword: 'rpw',
    extraRoles: [{ roleName: 'kb_xr_a', password: 'x', kind: 'login' }, { roleName: 'kb_fn_a', password: 'y', kind: 'function' }],
    dbCertificate: { host: `${P1}.${SUFFIX}`, leafCertPem: LEAF, leafKeyEnc: encryptRequired(LEAF_KEY) },
  };
}

async function run(cfg: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'pgb-gatetls-'));
  const prisma = { project: { findMany: jest.fn().mockResolvedValue([project(), { dbName: 'kb_two', dbUser: 'kb_user_two', dbPassword: 'p2' }]) } };
  const s: any = new PgBouncerService(prisma as any, { get: (k: string) => ({ 'pgbouncer.configDir': dir, ...cfg } as any)[k] } as any);
  s.ensureTlsCert = jest.fn().mockResolvedValue(false);
  s.supportsDbClientLimits = jest.fn().mockResolvedValue(false);
  s.sendReload = jest.fn().mockResolvedValue(undefined);
  await s.regenerateConfig();
  return { dir, select: prisma.project.findMany.mock.calls[0][0].select };
}

describe('gate-tls.json (DB_TLS_HOST_SUFFIX with PGBOUNCER_GATE_RULES)', () => {
  it('is not written, and no certificate is read, unless both are on', async () => {
    for (const cfg of [{}, { 'dbTls.hostSuffix': SUFFIX }, { 'pgbouncer.gateRules': true }]) {
      const { dir, select } = await run(cfg);
      expect(readdirSync(dir)).not.toContain('gate-tls.json');
      expect(select.dbCertificate).toBeUndefined();
    }
  });

  it('leaves out the platform-managed functions role, which the pooler still knows', async () => {
    const { dir, select } = await run({ 'dbTls.hostSuffix': SUFFIX, 'pgbouncer.gateRules': true });
    expect(select.extraRoles.select.kind).toBe(true);
    const roles = JSON.parse(readFileSync(join(dir, 'gate-tls.json'), 'utf8')).hosts[`${P1}.${SUFFIX}`].roles;
    expect(roles).toEqual(['kb_user_one', 'kb_user_one_readonly', 'kb_xr_a']);
    expect(readFileSync(join(dir, 'userlist.txt'), 'utf8')).toContain('kb_fn_a');
  });

  it('holds each project server certificate and decrypted key, mode 0600, and never a CA key', async () => {
    const { dir, select } = await run({ 'dbTls.hostSuffix': SUFFIX, 'pgbouncer.gateRules': true });
    expect(select.dbCertificate).toEqual({ select: { host: true, leafCertPem: true, leafKeyEnc: true } });
    expect(select.infrastructure).toEqual({ select: { id: true, pgContainerHost: true, pgContainerPort: true } });
    const path = join(dir, 'gate-tls.json');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const text = readFileSync(path, 'utf8');
    const file = JSON.parse(text);
    expect(file).toEqual({
      version: 1,
      hosts: {
        [`${P1}.${SUFFIX}`]: { projectId: P1, database: 'kb_one', roles: ['kb_user_one', 'kb_user_one_readonly', 'kb_xr_a'], cert: LEAF, key: LEAF_KEY },
      },
    });
    expect(text).not.toMatch(/enc:v1|caKey|ca_key/);
    // No temporary file is left beside it.
    expect(readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

describe('gate-tls.json across passes and replicas', () => {
  const ON = { 'dbTls.hostSuffix': SUFFIX, 'pgbouncer.gateRules': true };
  function service(cfg: Record<string, unknown>, findMany: jest.Mock) {
    const dir = mkdtempSync(join(tmpdir(), 'pgb-gatetls-'));
    const s: any = new PgBouncerService({ project: { findMany } } as any, { get: (k: string) => ({ 'pgbouncer.configDir': dir, ...cfg } as any)[k] } as any);
    s.ensureTlsCert = jest.fn().mockResolvedValue(false);
    s.supportsDbClientLimits = jest.fn().mockResolvedValue(false);
    s.sendReload = jest.fn().mockResolvedValue(undefined);
    return { s, dir, roles: () => JSON.parse(readFileSync(join(dir, 'gate-tls.json'), 'utf8')).hosts[`${P1}.${SUFFIX}`].roles };
  }

  it('runs one pass after another, so an older read of the database is never written last', async () => {
    const older = { ...project(), extraRoles: [] };
    const newer = project();
    const findMany = jest
      .fn()
      .mockImplementationOnce(() => new Promise((r) => setTimeout(() => r([older]), 100)))
      .mockImplementationOnce(() => Promise.resolve([newer]));
    const { s, roles } = service(ON, findMany);
    await Promise.all([s.regenerateConfig(), s.regenerateConfig()]);
    expect(roles()).toEqual(['kb_user_one', 'kb_user_one_readonly', 'kb_xr_a']);
  });

  it('a pass whose write failed is written again by the next reconcile pass', async () => {
    const findMany = jest.fn().mockResolvedValue([project()]);
    const { s, dir } = service(ON, findMany);
    const real = s.writeAtomically.bind(s);
    s.writeAtomically = jest.fn().mockRejectedValueOnce(new Error('disk full')).mockImplementation(real);
    await expect(s.regenerateConfig()).rejects.toThrow('disk full');
    expect(readdirSync(dir)).not.toContain('gate-tls.json');
    await s.regenerateConfig({ onlyIfChanged: true });
    expect(readdirSync(dir)).toContain('gate-tls.json');
  });

  it('reconciles at least every 60 s while per-project certificates are on, even with PGBOUNCER_RECONCILE_SECONDS=0', () => {
    const at = (cfg: Record<string, unknown>) => service(cfg, jest.fn()).s.reconcileSeconds();
    expect(at({ ...ON, 'pgbouncer.reconcileSeconds': 0 })).toBe(60);
    expect(at({ ...ON, 'pgbouncer.reconcileSeconds': 300 })).toBe(60);
    expect(at({ ...ON, 'pgbouncer.reconcileSeconds': 30 })).toBe(30);
    expect(at({ 'pgbouncer.reconcileSeconds': 0 })).toBe(0);
    expect(at({ 'pgbouncer.reconcileSeconds': 300 })).toBe(300);
  });

  it('never lists the platform role or database from config, nor a project on a dedicated database', async () => {
    const P3 = '33333333-3333-4333-8333-333333333333';
    const dedicated = { ...project(), id: P3, dbCertificate: { ...project().dbCertificate, host: `${P3}.${SUFFIX}` }, infrastructure: { id: 'i' } };
    const withPlatformRole = { ...project(), extraRoles: [{ roleName: 'platform_owner', password: 'x' }, { roleName: 'kb_xr_a', password: 'x' }] };
    const { s, dir, roles } = service({ ...ON, 'database.user': 'platform_owner', 'database.name': 'platform_db' }, jest.fn().mockResolvedValue([withPlatformRole, dedicated]));
    await s.regenerateConfig();
    expect(Object.keys(JSON.parse(readFileSync(join(dir, 'gate-tls.json'), 'utf8')).hosts)).toEqual([`${P1}.${SUFFIX}`]);
    expect(roles()).toEqual(['kb_user_one', 'kb_user_one_readonly', 'kb_xr_a']);
  });
});
