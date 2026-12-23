import { ExtraRoleDriftService } from './extra-role-drift.service';

describe('ExtraRoleDriftService', () => {
  const project = { dbHost: 'db', dbPort: 5432, infrastructure: null };
  const make = (rows: any[], actual: Record<string, string[]>) => {
    const roles = { memberships: jest.fn(async () => new Map(Object.entries(actual))) };
    const provisioning = {
      resolveAdminTarget: (p: any) => {
        if (p.dbHost === 'unknown') throw new Error('no credentials');
        return { host: p.dbHost, port: p.dbPort, user: 'u', password: 'p' };
      },
    };
    const prisma = { projectExtraRole: { findMany: jest.fn(async () => rows) } };
    return { svc: new ExtraRoleDriftService(prisma as any, roles as any, provisioning as any), roles };
  };

  it('names only the roles that hold more than their project chose', async () => {
    const { svc, roles } = make(
      [
        { projectId: 'p1', roleName: 'kb_xr_1', memberOf: 'authenticated', project },
        { projectId: 'p2', roleName: 'kb_xr_2', memberOf: 'none', project },
        { projectId: 'p3', roleName: 'kb_xr_3', memberOf: 'anon', project: { ...project, dbHost: 'unknown' } },
      ],
      { kb_xr_1: ['authenticated', 'service_role'] },
    );
    expect(await svc.check()).toEqual([{ projectId: 'p1', roleName: 'kb_xr_1', extra: ['service_role'] }]);
    expect(roles.memberships).toHaveBeenCalledTimes(1);
    expect(roles.memberships).toHaveBeenCalledWith(expect.objectContaining({ host: 'db' }), ['kb_xr_1', 'kb_xr_2']);
  });

  it('never throws when a server cannot be read', async () => {
    const { svc, roles } = make([{ projectId: 'p1', roleName: 'r', memberOf: 'none', project }], {});
    roles.memberships.mockRejectedValue(new Error('down'));
    expect(await svc.check()).toEqual([]);
  });
});
