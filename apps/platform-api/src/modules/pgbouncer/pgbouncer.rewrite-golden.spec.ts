/**
 * The whole config rewrite (database read -> every file the pooler reads) compared byte for byte
 * with files produced by the code as it was before dedicated compute sizes existed (golden files
 * in __golden__, generated from commit ffd28cad, the code before the pooler change, and committed on their own). With no
 * project on a dedicated compute host, the rewrite must keep producing exactly these bytes.
 */
process.env.PGBOUNCER_ADMIN_PASSWORD = 'adm';
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockRejectedValue(new Error('no pooler in tests')),
    end: jest.fn().mockResolvedValue(undefined),
  })),
}));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PgBouncerService } from './pgbouncer.service';
import { encryptRequired } from '../../common/crypto/field-crypto';

const GOLDEN = join(__dirname, '__golden__');

/** Every shape the pooler reads today: plain, read-only companion, extra roles, caps, restrictions, a Docker instance. */
function fixture() {
  return [
    { id: 'p1', teamId: 't1', dbName: 'kb_a', dbUser: 'kb_user_a', dbPassword: 'pa', dbReadonlyUser: null, dbReadonlyPassword: null, extraRoles: [], maxDbConnections: null, team: { subscription: { plan: { maxDbConnections: null } } } },
    {
      id: 'p2', teamId: 't1', dbName: 'kb_b', dbUser: 'kb_user_b', dbPassword: 'p"b', dbReadonlyUser: 'kb_ro_b', dbReadonlyPassword: 'rob',
      extraRoles: [{ roleName: 'kb_xr_0a1b', password: encryptRequired('xr-secret'), kind: 'login' }, { roleName: 'kb_fn_0a1b', password: 'fnpw', kind: 'function' }],
      maxDbConnections: 12, team: { subscription: { plan: { maxDbConnections: 30 } } },
      networkRestriction: { enabled: true, allowedCidrs: ['10.1.0.0/16', '203.0.113.7/32'], tlsRequired: true },
    },
    {
      id: 'p3', teamId: 't2', dbName: 'kb_c', dbUser: 'kb_user_c', dbPassword: 'pc', dbReadonlyUser: 'kb_ro_c', dbReadonlyPassword: null, extraRoles: [],
      maxDbConnections: null, team: { subscription: { plan: { maxDbConnections: 25 } } },
      networkRestriction: { enabled: false, allowedCidrs: [], tlsRequired: true },
      dbCertificate: { host: 'p3.db.example.test', leafCertPem: '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n', leafKeyEnc: encryptRequired('-----BEGIN PRIVATE KEY-----\nBBB\n-----END PRIVATE KEY-----\n') },
    },
    // A dedicated database in a Docker container (DEDICATED_DB_DRIVER unset/docker): the pooler line stays on the shared host as today.
    {
      id: 'p4', teamId: 't2', dbName: 'kb_d', dbUser: 'kb_user_d', dbPassword: 'pd', extraRoles: [], maxDbConnections: null, team: null,
      infrastructure: { id: 'i4', pgContainerHost: 'bf-pg-d', pgContainerPort: 5432 },
    },
  ];
}

const SCENARIOS: Record<string, { cfg: Record<string, unknown>; cert: boolean; clientLimits?: boolean }> = {
  defaults: { cfg: {}, cert: false },
  tuned: {
    cfg: {
      'pgbouncer.defaultMaxDbConnections': 15,
      'pgbouncer.dbClientLimits': true,
      'pgbouncer.serverResetQuery': 'RESET ALL',
      'pgbouncer.unixSocketDir': '/etc/pgbouncer',
      'pgbouncer.clientTlsMode': 'require',
      'database.host': 'pg-rw.basefyio-data.svc',
      'database.port': 5432,
    },
    cert: true,
    clientLimits: true,
  },
  gate: {
    cfg: {
      'pgbouncer.networkRestrictions': true,
      'pgbouncer.gateRules': true,
      'dbTls.hostSuffix': 'db.example.test',
      'database.user': 'kolaybase',
      'database.name': 'kolaybase',
    },
    cert: true,
  },
};

async function rewrite(name: string): Promise<Record<string, string>> {
  const s = SCENARIOS[name];
  const dir = mkdtempSync(join(tmpdir(), `pgb-golden-${name}-`));
  if (s.cert) {
    writeFileSync(join(dir, 'server.crt'), 'crt');
    writeFileSync(join(dir, 'server.key'), 'key');
  }
  const cfg: Record<string, unknown> = { 'pgbouncer.configDir': dir, ...s.cfg };
  const prisma = { project: { findMany: jest.fn(async () => fixture()) } };
  const svc = new PgBouncerService(prisma as any, { get: (k: string) => cfg[k] } as any);
  if (s.clientLimits) (svc as any).dbClientLimitsSupported = true;
  await svc.regenerateConfig();
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir).sort()) {
    if (f === 'server.crt' || f === 'server.key') continue;
    // The config directory is a fresh temporary path each run.
    out[f] = readFileSync(join(dir, f), 'utf-8').split(dir).join('<CONFIG_DIR>');
  }
  return out;
}

describe('pooler config rewrite, byte for byte against the pre-compute golden files', () => {
  it.each(Object.keys(SCENARIOS))('%s', async (name) => {
    const files = await rewrite(name);
    const goldenPath = join(GOLDEN, `${name}.json`);
    const golden = JSON.parse(readFileSync(goldenPath, 'utf-8')) as Record<string, string>;
    expect(Object.keys(files)).toEqual(Object.keys(golden));
    for (const f of Object.keys(golden)) expect(files[f]).toBe(golden[f]);
  });
});
