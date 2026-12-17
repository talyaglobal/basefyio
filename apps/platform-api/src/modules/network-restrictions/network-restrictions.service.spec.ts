jest.mock('../teams/role-permissions', () => ({ roleAllows: jest.fn().mockResolvedValue(true) }));
jest.mock('../pgbouncer/pgbouncer.service', () => ({ PgBouncerService: class {} }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { NetworkRestrictionsService } from './network-restrictions.service';
import { roleAllows } from '../teams/role-permissions';

function make(opts: { project?: any; member?: any; cfg?: Record<string, unknown>; regenerate?: jest.Mock } = {}) {
  const upsert = jest.fn(async ({ create }: any) => ({ ...create }));
  const prisma: any = {
    project: { findFirst: jest.fn().mockResolvedValue('project' in opts ? opts.project : { teamId: 't1' }) },
    teamMember: { findUnique: jest.fn().mockResolvedValue('member' in opts ? opts.member : { role: 'OWNER' }) },
    projectNetworkRestriction: { findUnique: jest.fn().mockResolvedValue(null), upsert },
  };
  const regenerate = opts.regenerate ?? jest.fn().mockResolvedValue(undefined);
  const svc = new NetworkRestrictionsService(prisma, { get: (k: string) => opts.cfg?.[k] } as any, { regenerateConfig: regenerate } as any);
  return { svc, prisma, upsert, regenerate };
}

describe('NetworkRestrictionsService', () => {
  beforeEach(() => (roleAllows as jest.Mock).mockResolvedValue(true));

  it('reads the defaults for a project with no rules', async () => {
    const { svc } = make({ cfg: { 'pgbouncer.networkRestrictions': true } });
    expect(await svc.get('p1', 'u1')).toMatchObject({ enabled: false, allowedCidrs: [], tlsRequired: false, enforced: true, clientAddressesVerified: false, tlsEnforcedByPlatform: false });
  });

  it('reports TLS as enforced by the platform only when the pooler refuses plaintext for everyone', async () => {
    expect((await make({ cfg: { 'pgbouncer.clientTlsMode': 'require' } }).svc.get('p1', 'u1')).tlsEnforcedByPlatform).toBe(true);
    expect((await make({ cfg: { 'pgbouncer.clientTlsMode': 'allow' } }).svc.get('p1', 'u1')).tlsEnforcedByPlatform).toBe(false);
    expect((await make().svc.get('p1', 'u1')).tlsEnforcedByPlatform).toBe(false);
  });

  it('keeps the stored TLS requirement when a save omits tlsRequired', async () => {
    const { svc, prisma, upsert } = make();
    prisma.projectNetworkRestriction.findUnique.mockResolvedValue({ tlsRequired: true });
    await svc.set('p1', 'u1', { enabled: false, allowedCidrs: [] }, null);
    expect(upsert.mock.calls[0][0].create.tlsRequired).toBe(true);
    expect(upsert.mock.calls[0][0].update.tlsRequired).toBe(true);
  });

  it('an explicit tlsRequired still wins, and a first save without it stores false', async () => {
    const { svc, prisma, upsert } = make();
    prisma.projectNetworkRestriction.findUnique.mockResolvedValue({ tlsRequired: true });
    await svc.set('p1', 'u1', { enabled: false, allowedCidrs: [], tlsRequired: false }, null);
    expect(upsert.mock.calls[0][0].update.tlsRequired).toBe(false);
    prisma.projectNetworkRestriction.findUnique.mockResolvedValue(null);
    await svc.set('p1', 'u1', { enabled: false, allowedCidrs: [] }, null);
    expect(upsert.mock.calls[1][0].update.tlsRequired).toBe(false);
  });

  it('refuses a caller who is not on the team', async () => {
    await expect(make({ member: null }).svc.get('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an unknown project', async () => {
    await expect(make({ project: null }).svc.get('p1', 'u1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a role without the credentials permission', async () => {
    (roleAllows as jest.Mock).mockResolvedValue(false);
    await expect(make().svc.set('p1', 'u1', { enabled: true, allowedCidrs: [] }, null)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('stores normalised ranges and refreshes the pooler', async () => {
    const { svc, upsert, regenerate } = make();
    const out = await svc.set('p1', 'u1', { enabled: true, allowedCidrs: ['203.0.113.7', '10.0.0.0/8'], tlsRequired: true }, '203.0.113.7');
    expect(upsert.mock.calls[0][0].create).toMatchObject({ projectId: 'p1', enabled: true, allowedCidrs: ['203.0.113.7/32', '10.0.0.0/8'], tlsRequired: true, updatedBy: 'u1' });
    expect(out.allowedCidrs).toEqual(['203.0.113.7/32', '10.0.0.0/8']);
    expect(regenerate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ enabled: 'yes', allowedCidrs: [] }, /enabled/],
    [{ enabled: true, allowedCidrs: ['not-an-ip'] }, /allowedCidrs/],
    [{ enabled: true, allowedCidrs: 'x' }, /allowedCidrs/],
    [{ enabled: true, allowedCidrs: [], tlsRequired: 'x' }, /tlsRequired/],
  ])('rejects bad input %j', async (body, message) => {
    await expect(make().svc.set('p1', 'u1', body as any, null)).rejects.toThrow(message);
  });

  it('refuses a list that locks the caller out unless they confirm', async () => {
    const { svc, upsert } = make();
    const err: any = await svc.set('p1', 'u1', { enabled: true, allowedCidrs: ['198.51.100.0/24'] }, '203.0.113.7').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ error: 'would_lock_out' });
    expect(upsert).not.toHaveBeenCalled();
    await svc.set('p1', 'u1', { enabled: true, allowedCidrs: ['198.51.100.0/24'], confirmLockout: true }, '203.0.113.7');
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('does not present an internal proxy address as the caller address', async () => {
    const { svc } = make();
    const err: any = await svc.set('p1', 'u1', { enabled: true, allowedCidrs: ['198.51.100.0/24'] }, '10.244.1.0').catch((e) => e);
    expect(err.getResponse().message).not.toContain('10.244.1.0');
    expect(err.getResponse().message).toContain('could not read your public address');
  });

  it('does not lock-check a disabled rule set or an empty list', async () => {
    const { svc, upsert } = make();
    await svc.set('p1', 'u1', { enabled: false, allowedCidrs: ['198.51.100.0/24'] }, '203.0.113.7');
    await svc.set('p1', 'u1', { enabled: true, allowedCidrs: [], tlsRequired: true }, '203.0.113.7');
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('keeps the saved rules when the pooler cannot be refreshed', async () => {
    const { svc, upsert } = make({ regenerate: jest.fn().mockRejectedValue(new Error('no pooler')) });
    await expect(svc.set('p1', 'u1', { enabled: true, allowedCidrs: [] }, null)).resolves.toMatchObject({ enabled: true });
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe('clientAddressesVerified', () => {
  const status = (over: any = {}) => ({
    version: 1,
    updatedAt: new Date().toISOString(),
    proxy: { required: true, trustedRanges: 1 },
    pooled: { listening: true, addressRules: 'enforce', upstream: 'socket' },
    ...over,
  });
  const withStatus = (s: unknown, cfg: Record<string, unknown> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'nr-status-'));
    if (s !== undefined) writeFileSync(join(dir, 'gate-status.json'), typeof s === 'string' ? s : JSON.stringify(s));
    return make({ cfg: { 'pgbouncer.gateRules': true, 'pgbouncer.clientAddressesVerified': true, 'pgbouncer.configDir': dir, ...cfg } }).svc;
  };

  it("needs the operator's word: without PGBOUNCER_CLIENT_ADDRESSES_VERIFIED nothing is claimed", async () => {
    expect((await withStatus(status(), { 'pgbouncer.clientAddressesVerified': false }).get('p1', 'u1')).clientAddressesVerified).toBe(false);
  });

  it("with a gate in the pod, also the gate's own report: header required, a trusted balancer, address lists enforced", async () => {
    expect((await withStatus(status()).get('p1', 'u1')).clientAddressesVerified).toBe(true);
    for (const s of [
      undefined,
      '{',
      status({ proxy: { required: false, trustedRanges: 1 } }),
      status({ proxy: { required: true, trustedRanges: 0 } }),
      status({ pooled: { addressRules: 'report' } }),
      status({ updatedAt: new Date(Date.now() - 10 * 60_000).toISOString() }),
      { version: 1, updatedAt: new Date().toISOString() },
    ]) {
      expect((await withStatus(s).get('p1', 'u1')).clientAddressesVerified).toBe(false);
    }
  });

  it('without a gate (the pooler sees addresses itself) the setting alone decides', async () => {
    expect((await withStatus(undefined, { 'pgbouncer.gateRules': false }).get('p1', 'u1')).clientAddressesVerified).toBe(true);
  });
});
