import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { TeamsService } from './teams.service';

/**
 * Security audit 2026-12-08 (teams/removeMember-admin-can-remove-owner): an ADMIN with
 * canRemoveMembers could remove the OWNER or another ADMIN. Nobody removes an OWNER through
 * this route; only an OWNER removes an ADMIN.
 */
type Role = 'OWNER' | 'ADMIN' | 'MEMBER';

function build(members: Record<string, Role>) {
  const rows = new Map(Object.entries(members));
  const prisma = {
    teamMember: {
      findUnique: jest.fn(async ({ where }: any) => {
        const role = rows.get(where.teamId_userId.userId);
        return role ? { teamId: 't1', userId: where.teamId_userId.userId, role } : null;
      }),
      findMany: jest.fn(async () => [...rows.keys()].map((userId) => ({ userId }))),
      deleteMany: jest.fn(async ({ where }: any) => {
        const role = rows.get(where.userId);
        if (!role) return { count: 0 };
        const allowed: Role[] | undefined = where.role?.in;
        if (allowed && !allowed.includes(role)) return { count: 0 };
        rows.delete(where.userId);
        return { count: 1 };
      }),
    },
    // No explicit permission rows: the ADMIN defaults apply (canRemoveMembers true).
    teamRolePermission: { findUnique: jest.fn(async () => null) },
  };
  const usage = { decrementMemberCount: jest.fn(async () => undefined) };
  const realtime = { publish: jest.fn(async () => undefined) };
  const svc = new TeamsService(prisma as any, {} as any, {} as any, usage as any, {} as any, realtime as any, {} as any);
  return { svc, rows, prisma };
}

describe('TeamsService.removeMember rank rules', () => {
  it('refuses an ADMIN removing the OWNER', async () => {
    const { svc, rows } = build({ owner: 'OWNER', a1: 'ADMIN', m: 'MEMBER' });
    await expect(svc.removeMember('t1', 'a1', 'owner')).rejects.toBeInstanceOf(ForbiddenException);
    expect(rows.get('owner')).toBe('OWNER');
  });

  it('refuses an ADMIN removing another ADMIN', async () => {
    const { svc, rows } = build({ owner: 'OWNER', a1: 'ADMIN', a2: 'ADMIN' });
    await expect(svc.removeMember('t1', 'a1', 'a2')).rejects.toBeInstanceOf(ForbiddenException);
    expect(rows.get('a2')).toBe('ADMIN');
  });

  it('refuses an OWNER removing another OWNER through this route', async () => {
    const { svc, rows } = build({ owner: 'OWNER', owner2: 'OWNER' });
    await expect(svc.removeMember('t1', 'owner', 'owner2')).rejects.toBeInstanceOf(ForbiddenException);
    expect(rows.get('owner2')).toBe('OWNER');
  });

  it('answers 404 for someone who is not in the team', async () => {
    const { svc } = build({ owner: 'OWNER' });
    await expect(svc.removeMember('t1', 'owner', 'ghost')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets an ADMIN remove a MEMBER', async () => {
    const { svc, rows } = build({ owner: 'OWNER', a1: 'ADMIN', m: 'MEMBER' });
    await expect(svc.removeMember('t1', 'a1', 'm')).resolves.toEqual({ message: 'Member removed' });
    expect(rows.has('m')).toBe(false);
  });

  it('lets the OWNER remove an ADMIN and a MEMBER', async () => {
    const { svc, rows } = build({ owner: 'OWNER', a1: 'ADMIN', m: 'MEMBER' });
    await svc.removeMember('t1', 'owner', 'a1');
    await svc.removeMember('t1', 'owner', 'm');
    expect([...rows.keys()]).toEqual(['owner']);
  });

  it('refuses when the target is promoted between the check and the delete', async () => {
    const { svc, rows, prisma } = build({ owner: 'OWNER', a1: 'ADMIN', m: 'MEMBER' });
    // The check sees a MEMBER; the row is an ADMIN by the time the delete runs.
    const orig = prisma.teamMember.findUnique.getMockImplementation()!;
    prisma.teamMember.findUnique.mockImplementation(async (args: any) => {
      const r = await orig(args);
      if (args.where.teamId_userId.userId === 'm') rows.set('m', 'ADMIN');
      return r;
    });
    await expect(svc.removeMember('t1', 'a1', 'm')).rejects.toBeInstanceOf(ForbiddenException);
    expect(rows.get('m')).toBe('ADMIN');
  });
});
