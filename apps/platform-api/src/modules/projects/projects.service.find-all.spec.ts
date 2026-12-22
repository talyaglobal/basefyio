import { ProjectsService } from './projects.service';

/** "All Teams" (#46): one aggregated list for the user's teams instead of one request per team. */
function build(memberships: string[], rows: any[]) {
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { warn: jest.fn() };
  svc.prisma = {
    teamMember: { findMany: jest.fn(async () => memberships.map((teamId) => ({ teamId }))) },
    project: { findMany: jest.fn(async () => rows) },
    user: { findMany: jest.fn(async () => [{ id: 'u1', firstName: 'Ada', lastName: 'L', email: 'a@x.io' }]) },
  };
  svc.getAdminPool = () => {
    throw new Error('no admin pool in tests');
  };
  return { svc: svc as ProjectsService, prisma: svc.prisma };
}

describe('ProjectsService.findAllForUser', () => {
  it('asks for the projects of all the user teams in a single query and labels each with its team', async () => {
    const { svc, prisma } = build(['t1', 't2'], [
      { id: 'p1', name: 'A', teamId: 't1', team: { name: 'Alpha' }, createdBy: 'u1', dbName: 'db1' },
      { id: 'p2', name: 'B', teamId: 't2', team: { name: 'Beta' }, createdBy: null, dbName: 'db2' },
    ]);
    const out: any[] = await svc.findAllForUser('u1');
    expect(prisma.project.findMany).toHaveBeenCalledTimes(1);
    const where = (prisma.project.findMany.mock.calls as any)[0][0].where;
    expect(where.teamId).toEqual({ in: ['t1', 't2'] });
    expect(where.status).toEqual({ notIn: ['DELETED', 'DEACTIVATED'] });
    expect(prisma.teamMember.findMany).toHaveBeenCalledWith({ where: { userId: 'u1' }, select: { teamId: true } });
    expect(out.map((p) => [p.id, p.teamId, p.teamName])).toEqual([['p1', 't1', 'Alpha'], ['p2', 't2', 'Beta']]);
    expect(out[0].createdByName).toBe('Ada L');
    expect(out[0]).not.toHaveProperty('team');
    expect(out[0]).not.toHaveProperty('dbName');
  });

  it('answers an empty list, with no project query, for a user in no team', async () => {
    const { svc, prisma } = build([], []);
    await expect(svc.findAllForUser('u1')).resolves.toEqual([]);
    expect(prisma.project.findMany).not.toHaveBeenCalled();
  });

  it('measures the databases by default and not at all with sizes: false', async () => {
    const row = { id: 'p1', name: 'A', teamId: 't1', team: { name: 'Alpha' }, createdBy: null, dbName: 'db1' };
    const { svc } = build(['t1'], [row]);
    const query = jest.fn(async () => ({ rows: [{ datname: 'db1', size_bytes: '8192' }] }));
    const getAdminPool = jest.fn(() => ({ connect: async () => ({ query, release: () => undefined }), end: async () => undefined }));
    (svc as any).getAdminPool = getAdminPool;

    const fast: any[] = await svc.findAllForUser('u1', { sizes: false });
    expect(getAdminPool).not.toHaveBeenCalled();
    expect(fast[0]).toMatchObject({ id: 'p1', teamName: 'Alpha' });
    expect(fast[0]).not.toHaveProperty('projectSizeBytes');

    const full: any[] = await svc.findAllForUser('u1');
    expect(getAdminPool).toHaveBeenCalledTimes(1);
    expect(full[0].projectSizeBytes).toBe(8192);
  });
});
