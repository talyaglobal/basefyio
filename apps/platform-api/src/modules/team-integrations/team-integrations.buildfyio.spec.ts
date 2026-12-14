// Set a 32-byte key before importing (field-crypto reads the env lazily and caches it).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TeamIntegrationsService } from './team-integrations.service';
import { TeamIntegrationsController } from './team-integrations.controller';
import { BuildfyioTeamTokenService } from '../integrations/buildfyio-team-token.service';
import { decryptField, encryptField, isEncrypted } from '../../common/crypto/field-crypto';

const ORGS = [{ id: 'org_1', slug: 'acme', name: 'Acme', role: 'owner' }];
const PROJECTS = [
  { id: 'prj_1', slug: 'web', name: 'Web', framework: 'nextjs', gitRepoFullName: null, productionBranch: 'main', updatedAt: null },
];

function makeService(team: Record<string, any> = {}) {
  const row = { id: 't1', buildfyioToken: null, buildfyioUser: null, ...team };
  const prisma: any = {
    team: {
      findUnique: jest.fn(async () => row),
      update: jest.fn(async () => ({})),
    },
    $executeRaw: jest.fn(async () => 0),
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  const buildfyio: any = {
    validateToken: jest.fn(async (token: string) => {
      if (token !== 'bfy_good') throw new BadRequestException('Invalid Buildfyio token');
      return { email: 'dev@example.com', orgs: ORGS };
    }),
    fetchProjects: jest.fn(async () => PROJECTS),
  };
  const config: any = { get: () => undefined };
  const tokens = new BuildfyioTeamTokenService(prisma, config, {} as any);
  const svc = new TeamIntegrationsService(prisma, config, {} as any, buildfyio, tokens);
  return { svc, prisma, buildfyio };
}

describe('TeamIntegrationsService Buildfyio', () => {
  it('validates the token against Buildfyio and stores it encrypted', async () => {
    const { svc, prisma, buildfyio } = makeService();
    const out = await svc.connectBuildfyioWithToken('t1', '  bfy_good  ');
    expect(buildfyio.validateToken).toHaveBeenCalledWith('bfy_good');
    expect(out).toEqual({ connected: true, user: 'dev@example.com' });
    const { where, data } = prisma.team.update.mock.calls[0][0];
    expect(where).toEqual({ id: 't1' });
    expect(isEncrypted(data.buildfyioToken)).toBe(true);
    expect(data.buildfyioToken).not.toContain('bfy_good');
    expect(decryptField(data.buildfyioToken)).toBe('bfy_good');
    expect(data.buildfyioUser).toBe('dev@example.com');
    expect(data).toMatchObject({ buildfyioAuthMethod: 'token', buildfyioRefreshToken: null, buildfyioTokenExpiresAt: null });
  });

  it('refuses an invalid or empty token without storing anything', async () => {
    const { svc, prisma } = makeService();
    await expect(svc.connectBuildfyioWithToken('t1', 'bfy_bad')).rejects.toThrow('Invalid Buildfyio token');
    await expect(svc.connectBuildfyioWithToken('t1', '   ')).rejects.toThrow('A Buildfyio API token is required');
    expect(prisma.team.update).not.toHaveBeenCalled();
  });

  it('status reports the connection and never the token', async () => {
    const { svc } = makeService({ buildfyioToken: encryptField('bfy_good'), buildfyioUser: 'dev@example.com' });
    const status = await svc.getBuildfyioStatus('t1');
    expect(status).toEqual({ connected: true, method: 'token', user: 'dev@example.com', oauthConfigured: false });
    expect(JSON.stringify(status)).not.toContain('bfy_good');
    expect(JSON.stringify(status)).not.toContain('enc:v1:');
  });

  it('status is not connected without a token', async () => {
    const { svc } = makeService();
    expect(await svc.getBuildfyioStatus('t1')).toEqual({ connected: false, oauthConfigured: false });
  });

  it('disconnect clears the token and the account name', async () => {
    const { svc, prisma } = makeService({ buildfyioToken: encryptField('bfy_good') });
    await svc.disconnectBuildfyio('t1');
    expect(prisma.team.update.mock.calls[0][0].data).toEqual({
      buildfyioToken: null,
      buildfyioUser: null,
      buildfyioRefreshToken: null,
      buildfyioTokenExpiresAt: null,
      buildfyioAuthMethod: null,
    });
  });

  it('lists workspaces and projects with the stored team token', async () => {
    const { svc, buildfyio } = makeService({ buildfyioToken: encryptField('bfy_good') });
    const out = await svc.listBuildfyioProjects('t1');
    expect(out).toEqual({ orgs: ORGS, orgId: 'org_1', projects: PROJECTS });
    expect(buildfyio.fetchProjects).toHaveBeenCalledWith('bfy_good', 'org_1');
    await expect(svc.listBuildfyioProjects('t1', 'org_other')).rejects.toThrow('no access to that workspace');
  });

  it('lookups refuse a team without a connection', async () => {
    const { svc } = makeService();
    await expect(svc.listBuildfyioProjects('t1')).rejects.toThrow('Buildfyio not connected for this team');
  });
});

describe('TeamIntegrationsController Buildfyio guards', () => {
  function build(opts: { member: boolean; manager: boolean }) {
    const service = {
      getBuildfyioStatus: jest.fn(async () => ({ connected: true })),
      connectBuildfyioWithToken: jest.fn(async () => ({ connected: true, user: 'dev@example.com' })),
      disconnectBuildfyio: jest.fn(async () => undefined),
      listBuildfyioProjects: jest.fn(async () => ({ orgs: [], orgId: null, projects: [] })),
    };
    const teams = {
      assertMember: jest.fn(async () => {
        if (!opts.member) throw new ForbiddenException('Not a member of this team');
      }),
      assertPermission: jest.fn(async () => {
        if (!opts.manager) throw new ForbiddenException('Missing permission');
      }),
    };
    return { ctrl: new TeamIntegrationsController(service as any, teams as any), service, teams };
  }
  const user = { sub: 'u1' } as any;

  it('a member without canManageIntegrations cannot connect or disconnect', async () => {
    const { ctrl, service, teams } = build({ member: true, manager: false });
    await expect(ctrl.connectBuildfyio('t1', 'bfy_good', user)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctrl.disconnectBuildfyio('t1', user)).rejects.toBeInstanceOf(ForbiddenException);
    expect(teams.assertPermission).toHaveBeenCalledWith('t1', 'u1', 'canManageIntegrations');
    expect(service.connectBuildfyioWithToken).not.toHaveBeenCalled();
    expect(service.disconnectBuildfyio).not.toHaveBeenCalled();
  });

  it('a manager can connect and disconnect', async () => {
    const { ctrl, service } = build({ member: true, manager: true });
    await expect(ctrl.connectBuildfyio('t1', 'bfy_good', user)).resolves.toEqual({ connected: true, user: 'dev@example.com' });
    await ctrl.disconnectBuildfyio('t1', user);
    expect(service.connectBuildfyioWithToken).toHaveBeenCalledWith('t1', 'bfy_good');
    expect(service.disconnectBuildfyio).toHaveBeenCalledWith('t1');
  });

  it('reads require team membership', async () => {
    const outsider = build({ member: false, manager: false });
    await expect(outsider.ctrl.getBuildfyioStatus('t1', user)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(outsider.ctrl.listBuildfyioProjects('t1', undefined, user)).rejects.toBeInstanceOf(ForbiddenException);
    expect(outsider.service.getBuildfyioStatus).not.toHaveBeenCalled();
    expect(outsider.service.listBuildfyioProjects).not.toHaveBeenCalled();

    const member = build({ member: true, manager: false });
    await expect(member.ctrl.getBuildfyioStatus('t1', user)).resolves.toEqual({ connected: true });
    await member.ctrl.listBuildfyioProjects('t1', 'org_1', user);
    expect(member.service.listBuildfyioProjects).toHaveBeenCalledWith('t1', 'org_1');
  });
});
