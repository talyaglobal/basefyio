jest.mock('../teams/role-permissions', () => ({ roleAllows: jest.fn().mockResolvedValue(true) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CustomDomainsService } from './custom-domains.service';
import { roleAllows } from '../teams/role-permissions';
import type { DomainProvisioner } from './provisioner';

const CFG = {
  enabled: true,
  cnameTarget: 'domains.basefyio.com',
  platformSuffix: '',
  reservedZones: ['basefyio.com'],
  maxPerProject: 2,
  provisioner: 'kubernetes',
  namespace: 'basefyio-app',
  issuerKind: 'Issuer',
  issuerName: 'basefyio-custom-domains',
  platformIssuer: 'letsencrypt-production',
  serviceName: 'api',
  servicePort: 4000,
  reconcileSeconds: 0,
  priceMonthlyCents: 0,
};

const GRANTED_PLAN = { name: 'pro', priceMonthly: 2500, features: { customDomains: true } };

function make(opts: { plan?: any; cfg?: Partial<typeof CFG> & { allowedTeams?: string[]; addsPerDay?: number }; existing?: any[]; addsToday?: { project?: number; user?: number } } = {}) {
  const rows = new Map<string, any>((opts.existing ?? []).map((r) => [r.id, r]));
  const prisma: any = {
    project: { findFirst: jest.fn().mockResolvedValue({ teamId: 't1' }) },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'OWNER' }) },
    subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'plan' in opts ? opts.plan : GRANTED_PLAN }) },
    projectCustomDomain: {
      findMany: jest.fn(async () => [...rows.values()]),
      count: jest.fn(async ({ where }: any = {}) => [...rows.values()].filter((r) => !where?.kind || r.kind === where.kind).length),
      findUnique: jest.fn(async ({ where }: any) => [...rows.values()].find((r) => r.hostname === where.hostname) ?? null),
      findFirst: jest.fn(async ({ where }: any) => {
        const r = rows.get(where.id);
        return r && r.projectId === where.projectId ? r : null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const r = { lastCheck: null, lastCheckedAt: null, lastError: null, verifiedAt: null, activatedAt: null, createdAt: new Date(), pendingSince: new Date(), ...data };
        rows.set(r.id, r);
        return r;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const r = { ...rows.get(where.id), ...data };
        rows.set(where.id, r);
        return r;
      }),
      delete: jest.fn(async ({ where }: any) => rows.delete(where.id)),
      deleteMany: jest.fn(async ({ where }: any) => {
        const r = rows.get(where.id);
        if (!r || (where.verifiedAt === null && r.verifiedAt)) return { count: 0 };
        rows.delete(where.id);
        return { count: 1 };
      }),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn(async ({ where }: any) => (where.actorUserId ? opts.addsToday?.user ?? 0 : opts.addsToday?.project ?? 0)),
    },
    projectActivityLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const config = { get: (k: string) => (k === 'customDomains' ? { ...CFG, ...opts.cfg } : k === 'publicApiUrl' ? 'https://api.basefyio.com' : undefined) };
  const svc = new CustomDomainsService(prisma, config as any);
  const provisioner: jest.Mocked<DomainProvisioner> = {
    mode: 'kubernetes',
    apply: jest.fn().mockResolvedValue(undefined),
    certificate: jest.fn().mockResolvedValue({ ready: true, failed: false }),
    remove: jest.fn().mockResolvedValue(undefined),
  } as any;
  const dnsOk = {
    txt: jest.fn(async (n: string) => [[`basefyio-domain-verification=${[...rows.values()].find((r) => n.endsWith(r.hostname))?.verificationToken}`]]),
    cname: jest.fn(async () => ['domains.basefyio.com']),
    a: jest.fn(async () => []),
    aaaa: jest.fn(async () => []),
  };
  svc.useDependencies({ dns: dnsOk, provisioner });
  return { svc, prisma, rows, provisioner, dnsOk };
}

describe('CustomDomainsService', () => {
  beforeEach(() => (roleAllows as jest.Mock).mockResolvedValue(true));

  it('reports the feature off without touching domains when the deployment has it off', async () => {
    const { svc, prisma } = make({ cfg: { enabled: false } });
    await expect(svc.overview('p1', 'u1')).resolves.toMatchObject({ enabled: false, domains: [], priceMonthlyCents: null });
    expect(prisma.projectCustomDomain.findMany).not.toHaveBeenCalled();
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('hides the price while it is 0 and shows it once set', async () => {
    expect((await make().svc.overview('p1', 'u1')).priceMonthlyCents).toBeNull();
    expect((await make({ cfg: { priceMonthlyCents: 1000 } }).svc.overview('p1', 'u1')).priceMonthlyCents).toBe(1000);
  });

  it('a project holds one name under the platform suffix (SEC-1218-21)', async () => {
    const { svc, prisma } = make({ cfg: { platformSuffix: 'basefyio.com', maxPerProject: 5 } });
    await expect(svc.add('p1', 'u1', { hostname: 'acme.basefyio.com' })).resolves.toMatchObject({ hostname: 'acme.basefyio.com' });
    await expect(svc.add('p1', 'u1', { hostname: 'other.basefyio.com' })).rejects.toThrow(/one name under basefyio\.com/);
    expect(prisma.projectCustomDomain.create).toHaveBeenCalledTimes(1);
    // The project's own domains are not limited by it.
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).resolves.toMatchObject({ status: 'pending_dns' });
  });

  it('the per-project number of platform names is configurable', async () => {
    const { svc } = make({ cfg: { platformSuffix: 'basefyio.com', maxPerProject: 5, platformPerProject: 2 } as any });
    await svc.add('p1', 'u1', { hostname: 'acme.basefyio.com' });
    await expect(svc.add('p1', 'u1', { hostname: 'acme2.basefyio.com' })).resolves.toBeDefined();
    await expect(svc.add('p1', 'u1', { hostname: 'acme3.basefyio.com' })).rejects.toThrow(/at most 2 names/);
  });

  it('refuses a free plan', async () => {
    const { svc } = make({ plan: { name: 'free', priceMonthly: 0 } });
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a paid plan that does not include the add-on (default deny, no price yet)', async () => {
    const { svc, prisma } = make({ plan: { name: 'business', priceMonthly: 9900 } });
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CUSTOM_DOMAIN_PLAN_REQUIRED' }),
    });
    expect(prisma.projectCustomDomain.create).not.toHaveBeenCalled();
    const o = await svc.overview('p1', 'u1');
    expect(o.planAllows).toBe(false);
    expect(o.planMessage).toContain('not included in your plan');
  });

  it('allows a team on the operator pilot list whatever its plan', async () => {
    const { svc } = make({ plan: null, cfg: { allowedTeams: ['t1'] } });
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).resolves.toMatchObject({ status: 'pending_dns' });
  });

  it('does not request a certificate once the grant is gone', async () => {
    const { svc, provisioner, prisma } = make();
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    prisma.subscription.findUnique.mockResolvedValue({ plan: { name: 'pro', priceMonthly: 2500 } });
    expect((await svc.verify('p1', 'u1', d.id)).status).toBe('verified');
    expect(provisioner.apply).not.toHaveBeenCalled();
  });

  it('rate-limits adds per project and per user over 24 hours', async () => {
    await expect(make({ addsToday: { project: 10 } }).svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({ code: 'CUSTOM_DOMAIN_RATE_LIMITED' }),
    });
    await expect(make({ addsToday: { user: 20 } }).svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toMatchObject({ status: 429 });
    await expect(make({ addsToday: { project: 9, user: 19 } }).svc.add('p1', 'u1', { hostname: 'api.example.com' })).resolves.toBeDefined();
    const { svc, prisma } = make({ cfg: { addsPerDay: 3 }, addsToday: { project: 3 } });
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toMatchObject({ status: 429 });
    expect(prisma.auditLog.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ action: 'custom_domain.add', metadataJson: { path: ['projectId'], equals: 'p1' } }),
    });
  });

  it('refuses a role without the credentials permission', async () => {
    (roleAllows as jest.Mock).mockResolvedValue(false);
    await expect(make().svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses bad names, names in use and more than the limit', async () => {
    const { svc } = make();
    await expect(svc.add('p1', 'u1', { hostname: '*.example.com' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.add('p1', 'u1', { hostname: 'domains.basefyio.com' })).rejects.toBeInstanceOf(BadRequestException);
    await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    await expect(svc.add('p1', 'u1', { hostname: 'API.example.com' })).rejects.toBeInstanceOf(ConflictException);
    await svc.add('p1', 'u1', { hostname: 'api2.example.com' });
    await expect(svc.add('p1', 'u1', { hostname: 'api3.example.com' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('adds a domain with its DNS records and an audit entry', async () => {
    const { svc, prisma } = make();
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    expect(d.status).toBe('pending_dns');
    expect(d.records.map((r) => r.type)).toEqual(['CNAME', 'TXT']);
    expect(d.records[1].name).toBe('_basefyio-challenge.api.example.com');
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'custom_domain.add', resourceType: 'custom_domain' }) }));
  });

  it('walks verify from pending_dns to active with the kubernetes provisioner', async () => {
    const { svc, provisioner } = make();
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    const v = await svc.verify('p1', 'u1', d.id);
    expect(v.status).toBe('active');
    expect(provisioner.apply).toHaveBeenCalledTimes(1);
    expect(await svc.projectForHost('API.example.com:443')).toBe('p1');
  });

  it('stops at verified with the manual provisioner', async () => {
    const { svc } = make({ cfg: { provisioner: 'manual' } });
    svc.useDependencies({ provisioner: { mode: 'manual', apply: jest.fn(), certificate: jest.fn(), remove: jest.fn() } as any });
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    expect((await svc.verify('p1', 'u1', d.id)).status).toBe('verified');
    expect((await svc.manifest('p1', 'u1', d.id)).yaml).toContain('"host": "api.example.com"');
  });

  it('stays pending with the reason while the TXT record is missing', async () => {
    const { svc, dnsOk } = make();
    dnsOk.txt.mockRejectedValue(new Error('ENOTFOUND'));
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    const v = await svc.verify('p1', 'u1', d.id);
    expect(v.status).toBe('pending_dns');
    expect(v.lastError).toContain('TXT record');
    expect(v.lastErrorCode).toMatchObject({ code: 'DOMAIN_TXT_MISSING', params: { record: '_basefyio-challenge.api.example.com' } });
    expect(await svc.projectForHost('api.example.com')).toBeNull();
  });

  it('keeps the domain verified and shows the error when the cluster refuses', async () => {
    const { svc, provisioner } = make();
    provisioner.apply.mockRejectedValue(new Error('forbidden'));
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    const v = await svc.verify('p1', 'u1', d.id);
    expect(v.status).toBe('verified');
    expect(v.lastError).toContain('forbidden');
    expect(v.lastErrorCode).toEqual({ code: 'DOMAIN_CERTIFICATE_NOT_REQUESTED', params: { error: 'forbidden' } });
  });

  it('removes the cluster objects before the row', async () => {
    const { svc, provisioner, rows } = make();
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    provisioner.remove.mockRejectedValueOnce(new Error('api down'));
    await expect(svc.remove('p1', 'u1', d.id)).rejects.toThrow('api down');
    expect(rows.size).toBe(1);
    await svc.remove('p1', 'u1', d.id);
    expect(rows.size).toBe(0);
  });

  it('does not reveal or touch another project\'s domain', async () => {
    const { svc } = make({ existing: [{ id: 'd9', projectId: 'other', hostname: 'x.example.com', status: 'active', kind: 'custom', verificationToken: 't', createdAt: new Date() }] });
    await expect(svc.verify('p1', 'u1', 'd9')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.remove('p1', 'u1', 'd9')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reuses the last DNS answer when Verify is pressed again within seconds', async () => {
    const { svc, dnsOk } = make();
    dnsOk.txt.mockRejectedValue(new Error('ENOTFOUND'));
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    await svc.verify('p1', 'u1', d.id);
    const calls = dnsOk.txt.mock.calls.length;
    const again = await svc.verify('p1', 'u1', d.id);
    expect(again.status).toBe('pending_dns');
    expect(dnsOk.txt.mock.calls.length).toBe(calls);
  });

  it('binds the hostname to its project from verification on, never before', async () => {
    const { svc, provisioner } = make();
    provisioner.certificate.mockResolvedValue({ ready: false, failed: false, message: 'waiting' });
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    expect(await svc.projectForHost('api.example.com')).toBeNull();
    expect((await svc.verify('p1', 'u1', d.id)).status).toBe('issuing');
    // A fresh instance: the first one cached the unverified answer for 60 s.
    const fresh = make({ existing: [{ id: d.id, projectId: 'p1', hostname: 'api.example.com', status: 'issuing', kind: 'custom', verificationToken: 't', verifiedAt: new Date(), createdAt: new Date() }] });
    expect(await fresh.svc.projectForHost('api.example.com')).toBe('p1');
  });

  describe('a hostname claimed by another project', () => {
    const old = (o: any = {}) => ({
      id: 'd-old', projectId: 'squatter', hostname: 'api.example.com', status: 'pending_dns', kind: 'custom',
      verificationToken: 'their-token', verifiedAt: null, createdAt: new Date(Date.now() - 48 * 3600e3),
      pendingSince: new Date(Date.now() - 48 * 3600e3), ...o,
    });

    it('is released when it stayed unverified for a day and still does not verify', async () => {
      const { svc, rows, provisioner, dnsOk, prisma } = make({ existing: [old()] });
      dnsOk.txt.mockResolvedValue([['basefyio-domain-verification=someone-else']]);
      const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
      expect(d.status).toBe('pending_dns');
      expect(rows.has('d-old')).toBe(false);
      expect(provisioner.remove).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'custom_domain.released' }) }));
    });

    it('is kept while it is young, once it is verified, or when its records now verify', async () => {
      for (const existing of [old({ pendingSince: new Date(), createdAt: new Date() }), old({ status: 'active', verifiedAt: new Date() })]) {
        const { svc } = make({ existing: [existing] });
        await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toBeInstanceOf(ConflictException);
      }
      const { svc, rows } = make({ existing: [old({ status: 'failed' })] });
      // dnsOk answers with the old claim's own token: its owner has the records in place.
      await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toBeInstanceOf(ConflictException);
      expect(rows.has('d-old')).toBe(true);
    });
  });

  describe('orphan sweep', () => {
    const managed = (name: string, ageMin: number) => ({ kind: 'Ingress' as const, name, createdAt: new Date(Date.now() - ageMin * 60_000) });

    it('removes only old objects whose domain row is gone', async () => {
      const { svc, provisioner } = make({ existing: [{ id: 'keep1', projectId: 'p1', hostname: 'a.example.com', status: 'active', kind: 'custom', verificationToken: 't', createdAt: new Date() }] });
      (provisioner as any).listManaged = jest.fn().mockResolvedValue([
        managed('custom-domain-keep1', 60),
        managed('custom-domain-gone1', 60),
        managed('custom-domain-young1', 1),
      ]);
      (provisioner as any).removeManaged = jest.fn().mockResolvedValue(undefined);
      const removed = await svc.sweepOrphans();
      expect(removed).toEqual(['Ingress/custom-domain-gone1']);
      expect((provisioner as any).removeManaged).toHaveBeenCalledTimes(1);
    });

    it('does nothing in manual mode or when the cluster list fails', async () => {
      const { svc, provisioner } = make();
      (provisioner as any).listManaged = jest.fn().mockRejectedValue(new Error('forbidden'));
      (provisioner as any).removeManaged = jest.fn();
      await expect(svc.sweepOrphans()).rejects.toThrow('forbidden');
      await expect(svc.reconcileAll()).resolves.toBeUndefined();
      expect((provisioner as any).removeManaged).not.toHaveBeenCalled();
      const manual = make({ cfg: { provisioner: 'manual' } });
      manual.svc.useDependencies({ provisioner: { mode: 'manual', apply: jest.fn(), certificate: jest.fn(), remove: jest.fn() } as any });
      await expect(manual.svc.sweepOrphans()).resolves.toEqual([]);
    });
  });

  it('the background pass reaches every waiting domain, however many wait for an operator', async () => {
    const existing = Array.from({ length: 401 }, (_, i) => ({
      id: `d${String(i).padStart(4, '0')}`, projectId: 'p1', hostname: `h${i}.example.com`, kind: 'custom', status: 'verified',
      createdAt: new Date(), project: { teamId: 't1' },
    }));
    const { svc, prisma, provisioner } = make({ existing });
    prisma.projectCustomDomain.findMany.mockImplementation(async ({ where, take }: any) =>
      existing.filter((r) => !where?.id || r.id > where.id.gt).slice(0, take ?? existing.length),
    );
    await svc.reconcileAll();
    expect(provisioner.apply).toHaveBeenCalledTimes(401);
  });
});
