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

function make(opts: { plan?: any; cfg?: Partial<typeof CFG>; existing?: any[] } = {}) {
  const rows = new Map<string, any>((opts.existing ?? []).map((r) => [r.id, r]));
  const prisma: any = {
    project: { findFirst: jest.fn().mockResolvedValue({ teamId: 't1' }) },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'OWNER' }) },
    subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'plan' in opts ? opts.plan : { name: 'pro', priceMonthly: 2500 } }) },
    projectCustomDomain: {
      findMany: jest.fn(async () => [...rows.values()]),
      count: jest.fn(async () => rows.size),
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
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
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

  it('refuses a free plan', async () => {
    const { svc } = make({ plan: { name: 'free', priceMonthly: 0 } });
    await expect(svc.add('p1', 'u1', { hostname: 'api.example.com' })).rejects.toBeInstanceOf(ForbiddenException);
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
    expect(await svc.projectForHost('api.example.com')).toBeNull();
  });

  it('keeps the domain verified and shows the error when the cluster refuses', async () => {
    const { svc, provisioner } = make();
    provisioner.apply.mockRejectedValue(new Error('forbidden'));
    const d = await svc.add('p1', 'u1', { hostname: 'api.example.com' });
    const v = await svc.verify('p1', 'u1', d.id);
    expect(v.status).toBe('verified');
    expect(v.lastError).toContain('forbidden');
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
});
