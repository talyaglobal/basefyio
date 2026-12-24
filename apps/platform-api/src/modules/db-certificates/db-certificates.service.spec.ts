process.env.DB_CRED_ENC_KEY = Buffer.alloc(32, 7).toString('base64');
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../pgbouncer/pgbouncer.service', () => ({ PgBouncerService: class {} }));

import { execFileSync } from 'child_process';
import { X509Certificate } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Logger, NotFoundException, ForbiddenException } from '@nestjs/common';
import { decryptRequired, isEncrypted, resetFieldCryptoKeyCacheForTests } from '../../common/crypto/field-crypto';
import { ALERT_DIRECT_UNAVAILABLE, ALERT_EXPIRING, ALERT_RENEWAL_FAILED, DbCertificatesService } from './db-certificates.service';

const DAY = 24 * 60 * 60 * 1000;
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const SUFFIX = 'db.example.test';

let haveOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  haveOpenssl = false;
}

/** An in-memory stand-in for the two tables, with the primary key's uniqueness. */
function fakePrisma(projects: Array<{ id: string; status?: string; teamId?: string; createdAt?: Date; infrastructure?: { id: string } }>) {
  const certs = new Map<string, any>();
  const proj = (id: string) => projects.find((p) => p.id === id);
  const live = (id: string) => (proj(id)?.status ?? 'ACTIVE') !== 'DELETED';
  const suffixOk = (r: any, where: any) => !where.host?.endsWith || r.host.endsWith(where.host.endsWith);
  const prisma: any = {
    certs,
    creates: 0,
    project: {
      findFirst: jest.fn(async ({ where }: any) => {
        const p: any = proj(where.id);
        return p && live(p.id) ? { id: p.id, teamId: p.teamId ?? 't1', infrastructure: p.infrastructure ?? null } : null;
      }),
      findMany: jest.fn(async ({ take }: any) =>
        projects.filter((p) => (p.status ?? 'ACTIVE') === 'ACTIVE' && !certs.has(p.id)).slice(0, take).map((p) => ({ id: p.id })),
      ),
    },
    teamMember: { findUnique: jest.fn(async () => ({ role: 'MEMBER' })) },
    projectDbCertificate: {
      findUnique: jest.fn(async ({ where, select }: any) => {
        const row = certs.get(where.projectId) ?? null;
        if (!row || !select) return row;
        return Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = certs.get(where.projectId);
        return row && live(where.projectId) ? { caCertPem: row.caCertPem, host: row.host } : null;
      }),
      create: jest.fn(async ({ data }: any) => {
        prisma.creates++;
        await new Promise((r) => setTimeout(r, 5));
        if (certs.has(data.projectId)) throw Object.assign(new Error('unique'), { code: 'P2002' });
        if (!proj(data.projectId)) throw Object.assign(new Error('fk'), { code: 'P2003' });
        certs.set(data.projectId, { ...data });
        return { ...data };
      }),
      findMany: jest.fn(async ({ where, take }: any) =>
        [...certs.values()]
          .filter((r) => r.leafExpiresAt < where.leafExpiresAt.lt && live(r.projectId) && suffixOk(r, where))
          .sort((a, b) => a.leafExpiresAt.getTime() - b.leafExpiresAt.getTime())
          .slice(0, take)
          .map((r) => ({ ...r })),
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = certs.get(where.projectId);
        if (!row || row.leafExpiresAt.getTime() !== where.leafExpiresAt.getTime()) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      count: jest.fn(async ({ where }: any) => [...certs.values()].filter((r) => r.leafExpiresAt < where.leafExpiresAt.lt && live(r.projectId) && suffixOk(r, where)).length),
    },
  };
  return prisma;
}

function make(opts: { cfg?: Record<string, unknown>; projects?: any[]; leader?: boolean } = {}) {
  const cfg: Record<string, unknown> = { 'dbTls.hostSuffix': SUFFIX, publicApiUrl: 'https://api.example.test', 'pgbouncer.externalPort': 6432, ...opts.cfg };
  const prisma = fakePrisma(opts.projects ?? [{ id: P1 }, { id: P2 }]);
  const pooler = { regenerateConfig: jest.fn().mockResolvedValue(undefined) };
  const alerts = { raise: jest.fn().mockResolvedValue(undefined), resolve: jest.fn().mockResolvedValue({ resolved: 0 }) };
  const leader = { isLeader: () => opts.leader ?? true };
  const svc = new DbCertificatesService(prisma, { get: (k: string) => cfg[k] } as any, pooler as any, leader as any, alerts as any);
  return { svc, prisma, pooler, alerts };
}

beforeAll(() => resetFieldCryptoKeyCacheForTests());
beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('DbCertificatesService while the feature is off', () => {
  it('issues nothing, backfills nothing and serves nothing', async () => {
    const { svc, prisma } = make({ cfg: { 'dbTls.hostSuffix': '' } });
    expect(await svc.ensure(P1)).toBeNull();
    expect(await svc.backfill()).toBe(0);
    svc.issueInBackground(P1);
    await svc.backfillTick();
    await svc.renewTick();
    expect(prisma.projectDbCertificate.create).not.toHaveBeenCalled();
    await expect(svc.publicCaCertificate(P1)).rejects.toBeInstanceOf(NotFoundException);
    expect(await svc.status(P1, 'u1')).toMatchObject({ enabled: false, available: false, host: null, caDownloadUrl: null });
  });
});

(haveOpenssl ? describe : describe.skip)('DbCertificatesService', () => {
  it('issues a CA and a server certificate, keys encrypted, for <projectId>.<suffix>', async () => {
    const { svc, prisma } = make();
    const row = (await svc.ensure(P1))!;
    expect(row.host).toBe(`${P1}.${SUFFIX}`);
    expect(isEncrypted(row.caKeyEnc) && isEncrypted(row.leafKeyEnc)).toBe(true);
    expect(row.caKeyEnc).not.toContain('PRIVATE KEY');
    expect(decryptRequired(row.caKeyEnc)).toContain('PRIVATE KEY');
    const leaf = new X509Certificate(row.leafCertPem);
    expect(leaf.verify(new X509Certificate(row.caCertPem).publicKey)).toBe(true);
    expect(leaf.checkHost(row.host)).toBe(row.host);
    expect(row.caFingerprint).toBe(new X509Certificate(row.caCertPem).fingerprint256);
    expect(prisma.certs.size).toBe(1);
  });

  it('concurrent issuance in one process generates once', async () => {
    const { svc, prisma } = make();
    const rows = await Promise.all([svc.ensure(P1), svc.ensure(P1), svc.ensure(P1)]);
    expect(prisma.creates).toBe(1);
    expect(new Set(rows.map((r) => r!.caFingerprint)).size).toBe(1);
  });

  it('two replicas racing end with exactly one CA, and both see it', async () => {
    const a = make();
    const b = new DbCertificatesService(a.prisma, { get: (k: string) => ({ 'dbTls.hostSuffix': SUFFIX } as any)[k] } as any, a.pooler as any);
    const [ra, rb] = await Promise.all([a.svc.ensure(P1), b.ensure(P1)]);
    expect(a.prisma.creates).toBe(2);
    expect(a.prisma.certs.size).toBe(1);
    expect(ra!.caFingerprint).toBe(rb!.caFingerprint);
    expect(ra!.caFingerprint).toBe(a.prisma.certs.get(P1).caFingerprint);
  });

  it('returns the existing row without issuing again', async () => {
    const { svc, prisma } = make();
    const first = await svc.ensure(P1);
    const again = await svc.ensure(P1);
    expect(prisma.creates).toBe(1);
    expect(again!.caFingerprint).toBe(first!.caFingerprint);
  });

  it('gives a deleted or unknown project nothing', async () => {
    const { svc } = make({ projects: [{ id: P1, status: 'DELETED' }] });
    expect(await svc.ensure(P1)).toBeNull();
    expect(await svc.ensure(P2)).toBeNull();
  });

  it('a failed issue in the background never throws, and the gate is refreshed after a success', async () => {
    const { svc, pooler } = make();
    svc.opensslOptions = { openssl: '/nonexistent/openssl' };
    expect(() => svc.issueInBackground(P1)).not.toThrow();
    // Joins the failing issue and waits for its end; a fixed wait let the next call join it on a slow machine.
    await expect(svc.ensure(P1)).rejects.toThrow();
    expect(pooler.regenerateConfig).not.toHaveBeenCalled();
    svc.opensslOptions = {};
    svc.issueInBackground(P1);
    for (let i = 0; i < 100 && pooler.regenerateConfig.mock.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(pooler.regenerateConfig).toHaveBeenCalledWith({ onlyIfChanged: true });
  });

  it('backfills in bounded batches, only on the cron leader', async () => {
    const projects = Array.from({ length: 5 }, (_, i) => ({ id: `${i}0000000-0000-4000-8000-000000000000` }));
    const follower = make({ projects, leader: false, cfg: { 'dbTls.backfillBatch': 2 } });
    await follower.svc.backfillTick();
    expect(follower.prisma.certs.size).toBe(0);
    const { svc, prisma, pooler } = make({ projects, cfg: { 'dbTls.backfillBatch': 2 } });
    expect(await svc.backfill()).toBe(2);
    expect(prisma.project.findMany.mock.calls[0][0]).toMatchObject({ where: { status: 'ACTIVE', dbCertificate: { is: null } }, take: 2 });
    expect(await svc.backfill()).toBe(2);
    expect(await svc.backfill()).toBe(1);
    expect(await svc.backfill()).toBe(0);
    expect(prisma.certs.size).toBe(5);
    expect(pooler.regenerateConfig).toHaveBeenCalledTimes(3);
  });

  it('renews a server certificate under the same CA 30 days before it ends', async () => {
    const { svc, prisma, alerts } = make();
    await svc.ensure(P1);
    await svc.ensure(P2);
    const row = prisma.certs.get(P1);
    const ca = row.caCertPem;
    const oldLeaf = row.leafCertPem;
    // P1 ends in 20 days, P2 in a year.
    row.leafExpiresAt = new Date(Date.now() + 20 * DAY);
    const out = await svc.renewAndCheck();
    expect(out).toEqual({ renewed: 1, failed: [], expiring: 0 });
    const renewed = prisma.certs.get(P1);
    expect(renewed.caCertPem).toBe(ca);
    expect(renewed.leafCertPem).not.toBe(oldLeaf);
    expect(new X509Certificate(renewed.leafCertPem).verify(new X509Certificate(ca).publicKey)).toBe(true);
    expect(renewed.leafExpiresAt.getTime()).toBeGreaterThan(Date.now() + 360 * DAY);
    expect(alerts.resolve).toHaveBeenCalledWith(ALERT_RENEWAL_FAILED);
    expect(alerts.resolve).toHaveBeenCalledWith(ALERT_EXPIRING);
  });

  it('alerts when a renewal fails and when less than 14 days are left', async () => {
    const { svc, prisma, alerts } = make();
    await svc.ensure(P1);
    prisma.certs.get(P1).leafExpiresAt = new Date(Date.now() + 10 * DAY);
    prisma.certs.get(P1).caKeyEnc = 'enc:v1:broken';
    const out = await svc.renewAndCheck();
    expect(out.failed).toEqual([P1]);
    expect(out.expiring).toBe(1);
    const kinds = alerts.raise.mock.calls.map((c: any[]) => c[0].kind);
    expect(kinds).toEqual([ALERT_RENEWAL_FAILED, ALERT_EXPIRING]);
    expect(alerts.raise.mock.calls[0][0]).toMatchObject({ severity: 'critical', metadata: { projectIds: [P1] } });
    // No key text in any alert.
    expect(JSON.stringify(alerts.raise.mock.calls)).not.toMatch(/PRIVATE KEY|enc:v1/);
  });

  it('does not renew a certificate issued for another host (operator decision)', async () => {
    const { svc, prisma } = make();
    await svc.ensure(P1);
    const row = prisma.certs.get(P1);
    row.host = `${P1}.old.example.test`;
    row.leafExpiresAt = new Date(Date.now() + 20 * DAY);
    expect((await svc.renewAndCheck()).renewed).toBe(0);
  });

  it('rows left from another suffix never crowd out the renewal batch or the expiry alert', async () => {
    const { svc, prisma, alerts } = make();
    await svc.ensure(P1);
    const p1 = prisma.certs.get(P1);
    p1.leafExpiresAt = new Date(Date.now() + 20 * DAY);
    // 200 rows (one whole batch) for the old suffix, all due sooner than P1.
    for (let i = 0; i < 200; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      prisma.certs.set(id, { ...p1, projectId: id, host: `${id}.old.example.test`, leafExpiresAt: new Date(Date.now() + 5 * DAY) });
    }
    const out = await svc.renewAndCheck();
    expect(out.renewed).toBe(1);
    expect(out.expiring).toBe(0);
    expect(alerts.raise).not.toHaveBeenCalled();
  });

  it('advertises no verified endpoint for a project on a dedicated database', async () => {
    const { svc } = make({ cfg: { 'dbTls.directLive': true, 'dbTls.poolerSniLive': true }, projects: [{ id: P1, infrastructure: { id: 'i1' } }] });
    await svc.ensure(P1);
    expect(await svc.status(P1, 'u1')).toMatchObject({ direct: { available: false }, verifiedPooler: { available: false } });
  });

  it('serves the CA certificate publicly and nothing else; 404 otherwise', async () => {
    const { svc } = make({ projects: [{ id: P1 }, { id: P2, status: 'DELETED' }] });
    await svc.ensure(P1);
    const pem = await svc.publicCaCertificate(P1);
    expect(pem).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(pem).not.toContain('PRIVATE');
    for (const id of [P2, '33333333-3333-4333-8333-333333333333', '../etc/passwd', '']) {
      await expect(svc.publicCaCertificate(id)).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('tells a member the host, fingerprint, expiry and what is live; never a key', async () => {
    const { svc, prisma } = make({ cfg: { 'dbTls.directLive': true, 'dbTls.directPort': 5432 } });
    expect(await svc.status(P1, 'u1')).toMatchObject({ enabled: true, available: false, host: `${P1}.${SUFFIX}`, direct: { available: false } });
    await svc.ensure(P1);
    const s = await svc.status(P1, 'u1');
    expect(s).toMatchObject({
      enabled: true,
      available: true,
      host: `${P1}.${SUFFIX}`,
      caFingerprintSha256: prisma.certs.get(P1).caFingerprint,
      caDownloadUrl: `https://api.example.test/api/public/projects/${P1}/database-ca.crt`,
      rootCertFile: 'basefyio-ca.crt',
      direct: { available: true, port: 5432, maxConnections: 3 },
      verifiedPooler: { available: false, port: 6432 },
    });
    expect(JSON.stringify(s)).not.toMatch(/PRIVATE|enc:v1|BEGIN/);
    prisma.teamMember.findUnique.mockResolvedValueOnce(null);
    await expect(svc.status(P1, 'stranger')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('DbCertificatesService gate status', () => {
  function withStatus(status: unknown) {
    const dir = mkdtempSync(join(tmpdir(), 'gate-status-'));
    if (status !== undefined) writeFileSync(join(dir, 'gate-status.json'), JSON.stringify(status));
    return make({ cfg: { 'pgbouncer.configDir': dir, 'dbTls.directLive': true } });
  }
  const now = Date.now();

  it('says nothing without a gate', async () => {
    const { svc, alerts } = withStatus(undefined);
    await svc.checkGateStatus(now);
    expect(alerts.raise).not.toHaveBeenCalled();
    expect(alerts.resolve).not.toHaveBeenCalled();
  });

  it('alerts while the direct listener refuses new sessions, and resolves when it accepts again', async () => {
    const bad = withStatus({ updatedAt: new Date(now).toISOString(), direct: { listening: true, acceptingNew: false, reason: 'PostgreSQL primary on node b' } });
    await bad.svc.checkGateStatus(now);
    expect(bad.alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: ALERT_DIRECT_UNAVAILABLE, severity: 'warning' }));
    const stale = withStatus({ updatedAt: new Date(now - 10 * 60_000).toISOString(), direct: { listening: true, acceptingNew: true } });
    await stale.svc.checkGateStatus(now);
    expect(stale.alerts.raise).toHaveBeenCalled();
    const good = withStatus({ updatedAt: new Date(now).toISOString(), direct: { listening: true, acceptingNew: true } });
    await good.svc.checkGateStatus(now);
    expect(good.alerts.raise).not.toHaveBeenCalled();
    expect(good.alerts.resolve).toHaveBeenCalledWith(ALERT_DIRECT_UNAVAILABLE);
  });

  it('a pod off PostgreSQL\'s node (served by the gate on that node) neither raises nor resolves', async () => {
    const off = withStatus({ updatedAt: new Date(now).toISOString(), direct: { configured: true, listening: false, acceptingNew: false, sameNode: false, reason: 'other node' } });
    await off.svc.checkGateStatus(now);
    expect(off.alerts.raise).not.toHaveBeenCalled();
    expect(off.alerts.resolve).not.toHaveBeenCalled();
    const broken = withStatus({ updatedAt: new Date(now).toISOString(), direct: { configured: true, listening: false, acceptingNew: false, sameNode: null, reason: 'the node check failed' } });
    await broken.svc.checkGateStatus(now);
    expect(broken.alerts.raise).toHaveBeenCalled();
  });

  it('a pod off PostgreSQL\'s node that knows no gate on that node to pass connections to raises', async () => {
    const lonely = withStatus({
      updatedAt: new Date(now).toISOString(),
      direct: { configured: true, listening: true, acceptingNew: false, sameNode: false, reason: 'other node', peerPort: 6435, peers: 0 },
    });
    await lonely.svc.checkGateStatus(now);
    expect(lonely.alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.stringContaining('knows no gate on that node') }));
    const served = withStatus({
      updatedAt: new Date(now).toISOString(),
      direct: { configured: true, listening: true, acceptingNew: false, sameNode: false, reason: 'other node', peerPort: 6435, peers: 1 },
    });
    await served.svc.checkGateStatus(now);
    expect(served.alerts.raise).not.toHaveBeenCalled();
  });
});
