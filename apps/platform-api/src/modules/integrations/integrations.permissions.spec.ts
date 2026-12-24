// A 32-byte key before importing (a typed Buildfyio token is stored encrypted).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

import { ForbiddenException } from '@nestjs/common';
import { IntegrationsService } from './integrations.service';

/**
 * SEC-1218-35: linking a project to a deployment target and pushing the project's credentials
 * there follow the team's permissions. Connecting needs "manage integrations"; the service key and
 * database URLs are synced only for a caller who may reveal credentials (and, for an API token,
 * holds secrets:read). Anyone else syncs the public variables only.
 */
const PROJECT = {
  id: 'p1',
  teamId: 't1',
  dbUser: 'kb_user_p1',
  dbPassword: 'db-pass',
  dbName: 'kb_p1',
  anonKey: 'bf_anon',
  serviceKey: 'bf_service',
  vercelToken: 'vc_tok',
  vercelProjectId: 'vp_1',
  vercelTeamId: null,
  buildfyioToken: null,
  buildfyioOrgId: 'org_1',
  buildfyioProjectId: 'prj_1',
};

const ALL_KEYS = [
  'NEXT_PUBLIC_BASEFYIO_URL',
  'NEXT_PUBLIC_BASEFYIO_ANON_KEY',
  'BASEFYIO_SERVICE_ROLE_KEY',
  'DATABASE_URL',
  'DIRECT_URL',
  'PROJECT_ID',
];
const PUBLIC_KEYS = ['NEXT_PUBLIC_BASEFYIO_URL', 'NEXT_PUBLIC_BASEFYIO_ANON_KEY', 'PROJECT_ID'];

function build(role: 'OWNER' | 'ADMIN' | 'MEMBER', perms: Record<string, boolean> | null = null): any {
  const svc = Object.create(IntegrationsService.prototype) as any;
  svc.logger = { log: jest.fn(), warn: jest.fn() };
  svc.getProjectWithAccess = jest.fn().mockResolvedValue({ ...PROJECT });
  svc.prisma = {
    project: { update: jest.fn(async () => ({})) },
    team: { findUnique: jest.fn(async () => ({ id: 't1', vercelOAuthToken: 'vc_team', buildfyioToken: null })) },
    teamMember: { findUnique: jest.fn(async () => ({ role })) },
    teamRolePermission: { findUnique: jest.fn(async () => perms) },
  };
  svc.activity = { append: jest.fn(async () => undefined) };
  svc.config = { get: (k: string) => ({ publicApiUrl: 'https://api.example.com' } as any)[k] };
  svc.vercel = {
    validateToken: jest.fn(async () => undefined),
    upsertEnvVars: jest.fn(async (_t: string, _p: string, _team: string | null, vars: Record<string, string>) => ({
      created: Object.keys(vars).length,
      updated: 0,
    })),
  };
  svc.buildfyio = {
    validateToken: jest.fn(async () => ({ email: 'dev@example.com', orgs: [{ id: 'org_1', slug: 'acme', name: 'Acme', role: 'owner' }] })),
    fetchProjects: jest.fn(async () => [{ id: 'prj_1', slug: 'web', name: 'Web' }]),
    upsertEnvVars: jest.fn(async (_t: string, _o: string, _p: string, list: any[]) => ({ created: list.length, updated: 0 })),
  };
  svc.buildfyioTeamTokens = { getTeamToken: jest.fn(async () => 'bfy_team'), retryOnUnauthorized: jest.fn((_t: string, tok: string, fn: any) => fn(tok)) };
  return svc;
}

const vercelPushed = (svc: any): string[] => Object.keys(svc.vercel.upsertEnvVars.mock.calls[0][3]);
const buildfyioPushed = (svc: any): string[] => svc.buildfyio.upsertEnvVars.mock.calls[0][3].map((v: any) => v.key);

describe('connecting a deployment target needs "manage integrations" (SEC-1218-35)', () => {
  it('refuses a plain member (default permissions) for Vercel and Buildfyio', async () => {
    const svc = build('MEMBER');
    await expect(svc.connectVercel('p1', 'u1', { token: 'vc_own', projectId: 'vp_x' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      svc.connectBuildfyio('p1', 'u1', { token: 'bfy_own', orgId: 'org_1', projectId: 'prj_1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
    expect(svc.vercel.validateToken).not.toHaveBeenCalled();
  });

  it('disconnecting needs it too', async () => {
    const member = build('MEMBER');
    await expect(member.disconnectVercel('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(member.disconnectBuildfyio('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(member.prisma.project.update).not.toHaveBeenCalled();
    for (const svc of [build('OWNER'), build('MEMBER', { canManageIntegrations: true })]) {
      await expect(svc.disconnectVercel('p1', 'u1')).resolves.toEqual({ connected: false });
      await expect(svc.disconnectBuildfyio('p1', 'u1')).resolves.toEqual({ connected: false });
    }
  });

  it('lets a member whose role was granted the permission connect', async () => {
    const svc = build('MEMBER', { canManageIntegrations: true, canResetDbPassword: false });
    await expect(svc.connectVercel('p1', 'u1', { token: 'vc_own', projectId: 'vp_x' })).resolves.toMatchObject({
      connected: true,
    });
  });

  it('owners and admins connect as before', async () => {
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const svc = build(role);
      await expect(svc.connectVercel('p1', 'u1', { token: 'vc_own', projectId: 'vp_x' })).resolves.toMatchObject({
        connected: true,
      });
      await expect(
        svc.connectBuildfyio('p1', 'u1', { token: 'bfy_own', orgId: 'org_1', projectId: 'prj_1' }),
      ).resolves.toMatchObject({ connected: true });
    }
  });
});

describe('syncing variables pushes credentials only for callers who may reveal them (SEC-1218-35)', () => {
  it('owners and admins sync all six variables, as before', async () => {
    for (const role of ['OWNER', 'ADMIN'] as const) {
      const svc = build(role);
      const v = await svc.syncEnvToVercel('p1', 'u1');
      expect(vercelPushed(svc).sort()).toEqual([...ALL_KEYS].sort());
      expect(v.skipped).toEqual([]);
      expect(v.notice).toBeUndefined();
      const b = await svc.syncEnvToBuildfyio('p1', 'u1');
      expect(buildfyioPushed(svc).sort()).toEqual([...ALL_KEYS].sort());
      expect(b.skipped).toEqual([]);
    }
  });

  it('a member without the credentials permission syncs the public variables only', async () => {
    const svc = build('MEMBER', { canManageIntegrations: true, canResetDbPassword: false });
    const v = await svc.syncEnvToVercel('p1', 'u1');
    expect(vercelPushed(svc).sort()).toEqual([...PUBLIC_KEYS].sort());
    expect(JSON.stringify(svc.vercel.upsertEnvVars.mock.calls)).not.toContain('bf_service');
    expect(JSON.stringify(svc.vercel.upsertEnvVars.mock.calls)).not.toContain('db-pass');
    expect(v.skipped.sort()).toEqual(['BASEFYIO_SERVICE_ROLE_KEY', 'DATABASE_URL', 'DIRECT_URL']);
    expect(v.notice).toMatch(/not synced/);

    const b = await svc.syncEnvToBuildfyio('p1', 'u1');
    expect(buildfyioPushed(svc).sort()).toEqual([...PUBLIC_KEYS].sort());
    expect(JSON.stringify(svc.buildfyio.upsertEnvVars.mock.calls)).not.toContain('db-pass');
    expect(b.skipped).toHaveLength(3);
  });

  it('a member holding the credentials permission syncs everything', async () => {
    const svc = build('MEMBER', { canResetDbPassword: true });
    await svc.syncEnvToVercel('p1', 'u1');
    expect(vercelPushed(svc).sort()).toEqual([...ALL_KEYS].sort());
  });

  it('an API token without secrets:read syncs the public variables only, even for the owner', async () => {
    const svc = build('OWNER');
    const v = await svc.syncEnvToVercel('p1', 'u1', ['integrations:write']);
    expect(vercelPushed(svc).sort()).toEqual([...PUBLIC_KEYS].sort());
    expect(v.skipped).toHaveLength(3);
  });

  it('an API token with secrets:read syncs everything for the owner', async () => {
    const svc = build('OWNER');
    await svc.syncEnvToBuildfyio('p1', 'u1', ['integrations:write', 'secrets:read']);
    expect(buildfyioPushed(svc).sort()).toEqual([...ALL_KEYS].sort());
  });
});
