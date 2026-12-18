// Set a 32-byte key before importing (field-crypto reads the env lazily and caches it).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

import { BadRequestException } from '@nestjs/common';
import { IntegrationsService } from './integrations.service';
import { of } from 'rxjs';
import { BuildfyioTeamTokenService } from './buildfyio-team-token.service';
import { BuildfyioUnauthorizedException } from './buildfyio.service';
import { decryptField, encryptField, isEncrypted } from '../../common/crypto/field-crypto';

const PROJECT = {
  id: 'p1',
  teamId: 't1',
  dbUser: 'kb_user_p1',
  dbPassword: 'db-pass',
  dbName: 'kb_p1',
  anonKey: 'bf_anon',
  serviceKey: 'bf_service',
  buildfyioToken: null as string | null,
  buildfyioOrgId: null as string | null,
  buildfyioProjectId: null as string | null,
};

function build(project: Partial<typeof PROJECT> = {}, teamToken: string | null = null): any {
  const svc = Object.create(IntegrationsService.prototype) as any;
  svc.logger = { log: jest.fn(), warn: jest.fn() };
  svc.getProjectWithAccess = jest.fn().mockResolvedValue({ ...PROJECT, ...project });
  svc.prisma = {
    project: { update: jest.fn(async () => ({})) },
    team: { findUnique: jest.fn(async () => ({ buildfyioToken: teamToken })) },

    // The caller owns the team: connecting and syncing everything works as it always did.
    teamMember: { findUnique: jest.fn(async () => ({ role: 'OWNER' })) },
  };
  svc.activity = { append: jest.fn(async () => undefined) };
  svc.config = { get: (k: string) => ({ publicApiUrl: 'https://api.example.com' } as any)[k] };
  svc.buildfyio = {
    validateToken: jest.fn(async () => ({ email: 'dev@example.com', orgs: [{ id: 'org_1', slug: 'acme', name: 'Acme', role: 'owner' }] })),
    fetchProjects: jest.fn(async () => [{ id: 'prj_1', slug: 'web', name: 'Web', framework: 'nextjs', gitRepoFullName: null, productionBranch: 'main', updatedAt: null }]),
    listProjects: jest.fn(async () => [{ id: 'prj_1', slug: 'web', name: 'Web', framework: 'nextjs', gitRepoFullName: null, productionBranch: 'main', updatedAt: null }]),
    dashboardUrl: jest.fn((slug: string) => `https://buildfyio.com/dashboard/projects/${slug}`),
    upsertEnvVars: jest.fn(async () => ({ created: 6, updated: 0 })),
    getDeployments: jest.fn(async () => []),
  };
  svc.buildfyioTeamTokens = new BuildfyioTeamTokenService(svc.prisma, svc.config, {} as any);
  return svc;
}

describe('Buildfyio integration (IntegrationsService)', () => {
  it('stores the token encrypted, never in clear', async () => {
    const svc = build();
    const out = await svc.connectBuildfyio('p1', 'u1', { token: 'bfy_secret', orgId: 'org_1', projectId: 'prj_1' });
    expect(out).toEqual({ connected: true, orgId: 'org_1', projectId: 'prj_1', projectName: 'Web', tokenSource: 'project' });
    const data = svc.prisma.project.update.mock.calls[0][0].data;
    expect(isEncrypted(data.buildfyioToken)).toBe(true);
    expect(data.buildfyioToken).not.toContain('bfy_secret');
    expect(decryptField(data.buildfyioToken)).toBe('bfy_secret');
    expect(data).toMatchObject({ buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' });
    expect(JSON.stringify(out)).not.toContain('bfy_secret');
  });

  it('refuses a workspace the token cannot reach and a project outside it', async () => {
    const svc = build();
    await expect(
      svc.connectBuildfyio('p1', 'u1', { token: 'bfy_x', orgId: 'org_other', projectId: 'prj_1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.connectBuildfyio('p1', 'u1', { token: 'bfy_x', orgId: 'org_1', projectId: 'prj_missing' }),
    ).rejects.toThrow('Buildfyio project not found in that workspace');
    expect(svc.prisma.project.update).not.toHaveBeenCalled();
  });

  it('reuses the stored token when switching project without a new one', async () => {
    const svc = build({ buildfyioToken: encryptField('bfy_stored') as string, buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_0' });
    await svc.connectBuildfyio('p1', 'u1', { orgId: 'org_1', projectId: 'prj_1' });
    expect(svc.buildfyio.validateToken).toHaveBeenCalledWith('bfy_stored');
  });

  it('status never returns the stored token', async () => {
    const svc = build({ buildfyioToken: encryptField('bfy_secret') as string, buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' });
    const status = await svc.getBuildfyioStatus('p1', 'u1');
    expect(status).toMatchObject({
      connected: true,
      orgId: 'org_1',
      projectId: 'prj_1',
      projectName: 'Web',
      dashboardUrl: 'https://buildfyio.com/dashboard/projects/web',
    });
    expect(status).not.toHaveProperty('token');
    expect(JSON.stringify(status)).not.toContain('bfy_secret');
    expect(svc.buildfyio.fetchProjects).toHaveBeenCalledWith('bfy_secret', 'org_1');
  });

  it('syncs the six variables with the credentials marked secret', async () => {
    const svc = build({ buildfyioToken: encryptField('bfy_secret') as string, buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' });
    const out = await svc.syncEnvToBuildfyio('p1', 'u1');
    expect(out).toMatchObject({ synced: true, created: 6, updated: 0 });
    const [token, orgId, projectId, vars] = svc.buildfyio.upsertEnvVars.mock.calls[0];
    expect([token, orgId, projectId]).toEqual(['bfy_secret', 'org_1', 'prj_1']);
    const byKey = Object.fromEntries(vars.map((v: any) => [v.key, v]));
    expect(Object.keys(byKey).sort()).toEqual(
      ['BASEFYIO_SERVICE_ROLE_KEY', 'DATABASE_URL', 'DIRECT_URL', 'NEXT_PUBLIC_BASEFYIO_ANON_KEY', 'NEXT_PUBLIC_BASEFYIO_URL', 'PROJECT_ID'],
    );
    expect(byKey.BASEFYIO_SERVICE_ROLE_KEY).toMatchObject({ value: 'bf_service', secret: true });
    expect(byKey.DATABASE_URL.secret).toBe(true);
    expect(byKey.DIRECT_URL.secret).toBe(true);
    expect(byKey.NEXT_PUBLIC_BASEFYIO_ANON_KEY).toMatchObject({ value: 'bf_anon', secret: false });
    expect(byKey.NEXT_PUBLIC_BASEFYIO_URL.value).toBe('https://api.example.com/api/proxy');
    expect(byKey.PROJECT_ID.value).toBe('p1');
  });

  it('sync refuses a project that is not connected', async () => {
    const svc = build();
    await expect(svc.syncEnvToBuildfyio('p1', 'u1')).rejects.toThrow('Buildfyio is not connected for this project');
  });

});

describe('Buildfyio team connection fallback (IntegrationsService)', () => {
  const teamSealed = () => encryptField('bfy_team') as string;

  it('connects with the team token when the project has none, without copying it', async () => {
    const svc = build({}, teamSealed());
    const out = await svc.connectBuildfyio('p1', 'u1', { orgId: 'org_1', projectId: 'prj_1' });
    expect(svc.buildfyio.validateToken).toHaveBeenCalledWith('bfy_team');
    expect(svc.prisma.team.findUnique.mock.calls[0][0].where).toEqual({ id: 't1' });
    const data = svc.prisma.project.update.mock.calls[0][0].data;
    expect(data).toEqual({ buildfyioToken: null, buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' });
    expect(out).toMatchObject({ connected: true, tokenSource: 'team' });
    expect(JSON.stringify(out)).not.toContain('bfy_team');
  });

  it('a typed token becomes the project token even when the team is connected', async () => {
    const svc = build({}, teamSealed());
    const out = await svc.connectBuildfyio('p1', 'u1', { token: 'bfy_own', orgId: 'org_1', projectId: 'prj_1' });
    expect(svc.buildfyio.validateToken).toHaveBeenCalledWith('bfy_own');
    expect(decryptField(svc.prisma.project.update.mock.calls[0][0].data.buildfyioToken)).toBe('bfy_own');
    expect(out.tokenSource).toBe('project');
  });

  it('the project token wins over the team token everywhere', async () => {
    const svc = build(
      { buildfyioToken: encryptField('bfy_own') as string, buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' },
      teamSealed(),
    );
    const status = await svc.getBuildfyioStatus('p1', 'u1');
    expect(status).toMatchObject({ connected: true, tokenSource: 'project' });
    expect(svc.buildfyio.fetchProjects).toHaveBeenCalledWith('bfy_own', 'org_1');
    await svc.getBuildfyioDeployments('p1', 'u1');
    expect(svc.buildfyio.getDeployments).toHaveBeenCalledWith('bfy_own', 'org_1', 'prj_1');
    await svc.syncEnvToBuildfyio('p1', 'u1');
    expect(svc.buildfyio.upsertEnvVars.mock.calls[0][0]).toBe('bfy_own');
    await svc.listBuildfyioProjects('p1', 'u1');
    expect(svc.buildfyio.validateToken).toHaveBeenCalledWith('bfy_own');
    expect(svc.prisma.team.findUnique).not.toHaveBeenCalled();
  });

  it('a project linked through the team uses the team token for status, deployments, env and lookups', async () => {
    const svc = build({ buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' }, teamSealed());
    const status = await svc.getBuildfyioStatus('p1', 'u1');
    expect(status).toMatchObject({ connected: true, tokenSource: 'team', projectName: 'Web' });
    expect(JSON.stringify(status)).not.toContain('bfy_team');
    await svc.getBuildfyioDeployments('p1', 'u1');
    expect(svc.buildfyio.getDeployments).toHaveBeenCalledWith('bfy_team', 'org_1', 'prj_1');
    await svc.syncEnvToBuildfyio('p1', 'u1');
    expect(svc.buildfyio.upsertEnvVars.mock.calls[0][0]).toBe('bfy_team');
    const list = await svc.listBuildfyioProjects('p1', 'u1');
    expect(svc.buildfyio.validateToken).toHaveBeenCalledWith('bfy_team');
    expect(list.orgId).toBe('org_1');
  });

  it('after the team disconnects, a team-linked project reads as not connected; one with its own token is unaffected', async () => {
    const teamLinked = build({ buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' }, null);
    expect(await teamLinked.getBuildfyioStatus('p1', 'u1')).toEqual({ connected: false });
    expect(await teamLinked.getBuildfyioDeployments('p1', 'u1')).toEqual([]);
    await expect(teamLinked.syncEnvToBuildfyio('p1', 'u1')).rejects.toThrow('Buildfyio is not connected for this project');

    const own = build({ buildfyioToken: encryptField('bfy_own') as string, buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' }, null);
    expect(await own.getBuildfyioStatus('p1', 'u1')).toMatchObject({ connected: true, tokenSource: 'project' });
  });

  it('without a project token or a team connection a token is still required', async () => {
    const svc = build({}, null);
    await expect(svc.connectBuildfyio('p1', 'u1', { orgId: 'org_1', projectId: 'prj_1' })).rejects.toThrow(
      'A Buildfyio API token is required',
    );
    await expect(svc.listBuildfyioProjects('p1', 'u1')).rejects.toThrow('A Buildfyio API token is required');
  });
});

describe('Buildfyio: a project on the team OAuth connection', () => {
  function oauthTeam(expiresInMs: number) {
    const row: Record<string, any> = {
      buildfyioToken: encryptField('bfy_old') as string,
      buildfyioRefreshToken: encryptField('rt_old') as string,
      buildfyioTokenExpiresAt: new Date(Date.now() + expiresInMs),
      buildfyioAuthMethod: 'oauth',
    };
    const svc = build({ buildfyioOrgId: 'org_1', buildfyioProjectId: 'prj_1' });
    svc.prisma.team = {
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async ({ data }: any) => Object.assign(row, data)),
    };
    svc.prisma.$executeRaw = jest.fn(async () => 0);
    svc.prisma.$transaction = jest.fn(async (fn: any) => fn(svc.prisma));
    const post = jest.fn(() => of({ data: { access_token: 'bfy_new', expires_in: 3600, refresh_token: 'rt_new' } }));
    const config: any = { get: (k: string) => (k === 'buildfyio.oauthClientId' ? 'bfy_client' : undefined) };
    svc.buildfyioTeamTokens = new BuildfyioTeamTokenService(svc.prisma, config, { post } as any);
    return { svc, row, post };
  }

  it('uses a refreshed token when the stored one is about to expire', async () => {
    const { svc, row, post } = oauthTeam(10_000);
    await svc.getBuildfyioDeployments('p1', 'u1');
    expect(post).toHaveBeenCalledTimes(1);
    expect(svc.buildfyio.getDeployments).toHaveBeenCalledWith('bfy_new', 'org_1', 'prj_1');
    expect(decryptField(row.buildfyioRefreshToken)).toBe('rt_new');
  });

  it('refreshes once and retries the env sync when Buildfyio answers 401', async () => {
    const { svc, post } = oauthTeam(30 * 60_000);
    svc.buildfyio.upsertEnvVars = jest.fn(async (token: string) => {
      if (token === 'bfy_old') throw new BuildfyioUnauthorizedException();
      return { created: 6, updated: 0 };
    });
    const out = await svc.syncEnvToBuildfyio('p1', 'u1');
    expect(out).toMatchObject({ synced: true, created: 6 });
    expect(svc.buildfyio.upsertEnvVars.mock.calls.map((c: any[]) => c[0])).toEqual(['bfy_old', 'bfy_new']);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
