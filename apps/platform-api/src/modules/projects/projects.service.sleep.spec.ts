import { ForbiddenException } from '@nestjs/common';
import { activityCodes } from '../../common/text-codes/text-codes';
import { ProjectsService } from './projects.service';

/**
 * Deactivating a project on request: the same state the idle sweep
 * produces, chosen by the customer from the status badge. A pause, not a
 * lock — nothing is deleted and a keyed request activates it again.
 */
function build(opts: { status: 'ACTIVE' | 'PAUSED' | 'DEACTIVATED'; role?: 'OWNER' | 'ADMIN' | 'MEMBER'; creator?: string; count?: number; after?: 'ACTIVE' }) {
  const project = {
    id: 'p1',
    teamId: 't1',
    name: 'commitcamp',
    slug: 'commitcamp',
    status: opts.status,
    pausedAt: null,
    idleWarningSentAt: null,
    dbHost: 'postgres',
    dbPort: 5432,
    createdBy: opts.creator ?? 'u1',
    keycloakRealm: 'bf-commitcamp',
    githubToken: null,
    vercelToken: null,
    embeddingApiKey: null,
    githubOwner: null,
    githubRepo: null,
    githubBranch: null,
    vercelProjectId: null,
    folder: null,
    tags: [],
    parent: null,
  };
  const prisma = {
    projectActivityLog: { findFirst: jest.fn().mockResolvedValue(null) },
    projectRepoMigration: { findFirst: jest.fn().mockResolvedValue(null) },
    project: {
      findFirst: jest.fn().mockResolvedValue(project),
      updateMany: jest.fn().mockResolvedValue({ count: opts.count ?? 1 }),
      findUnique: jest.fn().mockResolvedValue({ status: opts.after ?? 'PAUSED' }),
    },
    teamRolePermission: { findUnique: jest.fn().mockResolvedValue(null) },
    teamMember: {
      findUnique: jest.fn().mockResolvedValue({ teamId: 't1', userId: 'u1', role: opts.role ?? 'OWNER' }),
      findMany: jest.fn().mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: 'u1', firstName: 'Ada', lastName: 'L', email: 'ada@example.com' }),
    },
  };
  const pgbouncer = { regenerateConfig: jest.fn().mockResolvedValue(undefined) };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const realtime = { publish: jest.fn().mockResolvedValue(undefined) };
  const keycloak = { disableRealm: jest.fn().mockResolvedValue(undefined), enableRealm: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const s3Keys = { syncProjectPolicy: jest.fn().mockResolvedValue(undefined) };
  const unused = {} as any;
  const usage = { recalculateTeamUsage: jest.fn().mockResolvedValue(undefined) };
  const svc = new ProjectsService(
    prisma as any,
    keycloak as any,
    config as any,
    pgbouncer as any,
    activity as any,
    unused,
    usage as any,
    unused,
    realtime as any,
    unused,
    unused,
    unused,
    unused, // ProjectExtraRoleService
    undefined, // BootTaskService
    undefined, // StorageService
    s3Keys as any,
  );
  return { svc, prisma, pgbouncer, activity, realtime, keycloak, s3Keys, usage };
}

describe('ProjectsService.sleep — a project deactivated from the dashboard', () => {
  it('deactivates an active project for its owner, closes sign-in, and records who did it', async () => {
    const { svc, prisma, pgbouncer, activity, realtime, keycloak } = build({ status: 'ACTIVE' });

    const out = await svc.sleep('p1', 'u1');

    expect(out).toEqual({ message: 'Project deactivated' });
    expect(keycloak.disableRealm).toHaveBeenCalledWith('bf-commitcamp');
    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', status: 'ACTIVE' },
      // deactivatedAt marks a deactivation by a person (#314), which gives the plan slot back.
      data: { status: 'PAUSED', pausedAt: expect.any(Date), deactivatedAt: expect.any(Date), idleWarningSentAt: null },
    });
    expect(pgbouncer.regenerateConfig).toHaveBeenCalledTimes(1);
    expect(activity.append).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ userId: 'u1', title: 'Project deactivated' }),
    );
    expect(realtime.publish).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'p1', payload: expect.objectContaining({ status: 'PAUSED' }) }),
    );
  });

  it('says that a request activates it again, in words the dashboard can translate', async () => {
    const { svc, activity } = build({ status: 'ACTIVE' });
    await svc.sleep('p1', 'u1');
    const row = activity.append.mock.calls[0][1];
    expect(row.detail).toMatch(/a request carrying its key activates it again/);
    expect(activityCodes(row).detailCode?.code).toBe('ACTIVITY_DEACTIVATED_UNTIL_REQUEST');
  });

  it('opens sign-in again when a request activated the project while it was being deactivated', async () => {
    const raced = build({ status: 'ACTIVE', after: 'ACTIVE' });
    await raced.svc.sleep('p1', 'u1');
    expect(raced.keycloak.disableRealm.mock.invocationCallOrder[0]).toBeLessThan(raced.keycloak.enableRealm.mock.invocationCallOrder[0]);

    const quiet = build({ status: 'ACTIVE' });
    await quiet.svc.sleep('p1', 'u1');
    expect(quiet.keycloak.enableRealm).not.toHaveBeenCalled();
  });

  it('gives its plan slot back: the cached project count is recounted (#406)', async () => {
    const { svc, usage } = build({ status: 'ACTIVE' });
    await svc.sleep('p1', 'u1');
    expect(usage.recalculateTeamUsage).toHaveBeenCalledWith('t1');
  });

  it('closes its S3 keys at once instead of at the next sweep (#314)', async () => {
    const { svc, s3Keys } = build({ status: 'ACTIVE' });
    await svc.sleep('p1', 'u1');
    expect(s3Keys.syncProjectPolicy).toHaveBeenCalledWith('p1');
  });

  it('leaves the S3 keys alone when nothing was deactivated', async () => {
    const { svc, s3Keys } = build({ status: 'ACTIVE', count: 0 });
    await svc.sleep('p1', 'u1');
    expect(s3Keys.syncProjectPolicy).not.toHaveBeenCalled();
  });

  it('lets the creator do it even when they are not the owner', async () => {
    const { svc, prisma } = build({ status: 'ACTIVE', role: 'MEMBER', creator: 'u1' });

    await expect(svc.sleep('p1', 'u1')).resolves.toEqual({ message: 'Project deactivated' });
    expect(prisma.project.updateMany).toHaveBeenCalledTimes(1);
  });

  it('is what the deactivate route does too — one state, one meaning', async () => {
    const { svc, prisma } = build({ status: 'ACTIVE' });

    await expect(svc.deactivate('p1', 'u1')).resolves.toEqual({ message: 'Project deactivated' });
    expect(prisma.project.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PAUSED' }) }),
    );
  });

  it('survives a realm that cannot be reached — the status flip is what matters', async () => {
    const { svc, keycloak } = build({ status: 'ACTIVE' });
    keycloak.disableRealm.mockRejectedValueOnce(new Error('keycloak down'));

    await expect(svc.sleep('p1', 'u1')).resolves.toEqual({ message: 'Project deactivated' });
  });

  it('lets an admin deactivate a project they did not create (role grants canDeleteProjects)', async () => {
    const prev = process.env.ORG_PERMISSIONS_ENFORCED;
    process.env.ORG_PERMISSIONS_ENFORCED = 'on';
    try {
      const { svc, prisma } = build({ status: 'ACTIVE', role: 'ADMIN', creator: 'someone-else' });
      await svc.sleep('p1', 'u1');
      expect(prisma.project.updateMany).toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete process.env.ORG_PERMISSIONS_ENFORCED;
      else process.env.ORG_PERMISSIONS_ENFORCED = prev;
    }
  });

  it('refuses a member who did not create it', async () => {
    const { svc, prisma } = build({ status: 'ACTIVE', role: 'MEMBER', creator: 'someone-else' });

    await expect(svc.sleep('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });

  it('is a no-op for a project that is already deactivated', async () => {
    const { svc, prisma, activity } = build({ status: 'PAUSED' });

    await expect(svc.sleep('p1', 'u1')).resolves.toEqual({ message: 'Project is already deactivated' });
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('refuses a legacy DEACTIVATED row — activation is its only way out', async () => {
    const { svc } = build({ status: 'DEACTIVATED' });

    await expect(svc.sleep('p1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('records nothing when another tab got there first', async () => {
    const { svc, activity, pgbouncer } = build({ status: 'ACTIVE', count: 0 });

    await expect(svc.sleep('p1', 'u1')).resolves.toEqual({ message: 'Project is already deactivated' });
    expect(activity.append).not.toHaveBeenCalled();
    expect(pgbouncer.regenerateConfig).not.toHaveBeenCalled();
  });
});
