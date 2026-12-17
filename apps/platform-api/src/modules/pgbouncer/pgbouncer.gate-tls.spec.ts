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
    extraRoles: [{ roleName: 'kb_xr_a', password: 'x' }],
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

  it('holds each project server certificate and decrypted key, mode 0600, and never a CA key', async () => {
    const { dir, select } = await run({ 'dbTls.hostSuffix': SUFFIX, 'pgbouncer.gateRules': true });
    expect(select.dbCertificate).toEqual({ select: { host: true, leafCertPem: true, leafKeyEnc: true } });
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
