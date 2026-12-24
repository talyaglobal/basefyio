import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { activeTeamOf } from './active-team';
import { TeamsService } from './teams.service';

type Role = 'OWNER' | 'ADMIN' | 'MEMBER';

/** Members of team t1 in memory. `beforeWrite` runs once after the checks: what another request did meanwhile. */
function build(roles: Record<string, Role>, beforeWrite?: (rows: Map<string, Role>) => void) {
  const rows = new Map(Object.entries(roles));
  let pending = beforeWrite;
  const meanwhile = () => {
    const f = pending;
    pending = undefined;
    f?.(rows);
  };
  const hit = (where: any) => {
    const role = rows.get(where.userId);
    if (!role) return false;
    return !where.role || (typeof where.role === 'string' ? role === where.role : role !== where.role.not);
  };
  const teamMember = {
    findUnique: jest.fn(async ({ where }: any) => {
      const { userId } = where.teamId_userId;
      return rows.has(userId) ? { teamId: 't1', userId, role: rows.get(userId) } : null;
    }),
    findMany: jest.fn(async () => [...rows.keys()].map((userId) => ({ userId }))),
    updateMany: jest.fn(async ({ where, data }: any) => {
      meanwhile();
      if (!hit(where)) return { count: 0 };
      rows.set(where.userId, data.role);
      return { count: 1 };
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      meanwhile();
      return { count: hit(where) && rows.delete(where.userId) ? 1 : 0 };
    }),
  };
  const prisma: any = { teamMember };
  prisma.$transaction = async (run: any) => {
    const before = new Map(rows);
    try {
      return await run(prisma);
    } catch (err) {
      rows.clear();
      before.forEach((v, k) => rows.set(k, v));
      throw err;
    }
  };
  const usage = { decrementMemberCount: jest.fn(async () => undefined) };
  const svc = new TeamsService(prisma, {} as any, {} as any, usage as any, {} as any, { publish: jest.fn() } as any, {} as any);
  const owners = () => [...rows].filter(([, r]) => r === 'OWNER').map(([u]) => u);
  return { svc, rows, owners };
}

describe('a team always has exactly one owner', () => {
  it('two transfers at the same moment: only the first counts', async () => {
    const { svc, owners } = build({ a: 'OWNER', b: 'MEMBER', c: 'MEMBER' }, (rows) => rows.set('a', 'MEMBER').set('b', 'OWNER'));
    await expect(svc.transferOwnership('t1', 'a', 'c')).rejects.toBeInstanceOf(ForbiddenException);
    // The other request's result stands; this one adds no second owner.
    expect(owners()).not.toContain('c');
  });

  it('a transfer to someone who has just left keeps the owner', async () => {
    const { svc, owners } = build({ a: 'OWNER', b: 'MEMBER' }, (rows) => rows.delete('b'));
    await expect(svc.transferOwnership('t1', 'a', 'b')).rejects.toThrow('not a member');
    expect(owners()).toEqual(['a']);
  });

  it('a role change hands out ADMIN and MEMBER, never a second OWNER', async () => {
    const { svc, rows, owners } = build({ a: 'OWNER', b: 'MEMBER' });
    for (const role of ['OWNER', 'admin', undefined, { set: 'OWNER' }]) {
      await expect(svc.updateMemberRole('t1', 'a', 'b', role as any)).rejects.toMatchObject({ status: 400 });
    }
    expect(owners()).toEqual(['a']);
    await svc.updateMemberRole('t1', 'a', 'b', 'ADMIN');
    expect(rows.get('b')).toBe('ADMIN');
  });

  it('a missing or mistyped field is a 400, not a server error', async () => {
    const { svc } = build({ a: 'OWNER', b: 'MEMBER' });
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['create without a name', () => svc.create(undefined as any, 'a')],
      ['create with a number', () => svc.create(5 as any, 'a')],
      ['rename to one letter', () => svc.updateTeamName('t1', 'a', 'x')],
      ['choose no team', () => svc.setActiveTeam('a', undefined as any)],
      ['transfer to an object', () => svc.transferOwnership('t1', 'a', { not: 'a' } as any)],
      ['permissions of an unknown role', () => svc.updateRolePermissions('t1', 'a', 'OWNER' as any, {})],
      ['a permission that is a text', () => svc.updateRolePermissions('t1', 'a', 'ADMIN', { canRenameTeam: 'yes' } as any)],
      ['no permissions', () => svc.updateRolePermissions('t1', 'a', 'ADMIN', undefined as any)],
    ];
    for (const [what, call] of calls) {
      const status = await call().then(() => 'accepted', (e) => e.status);
      expect([what, status]).toEqual([what, 400]);
    }
  });

  it('a normal transfer moves the role', async () => {
    const { svc, rows } = build({ a: 'OWNER', b: 'ADMIN' });
    await svc.transferOwnership('t1', 'a', 'b');
    expect(Object.fromEntries(rows)).toEqual({ a: 'MEMBER', b: 'OWNER' });
  });

  it('someone made owner while leaving stays', async () => {
    const { svc, owners } = build({ a: 'OWNER', b: 'MEMBER' }, (rows) => rows.set('a', 'MEMBER').set('b', 'OWNER'));
    await expect(svc.leaveTeam('t1', 'b')).rejects.toThrow('Transfer ownership');
    expect(owners()).toEqual(['b']);
  });

  it('a role change cannot take the role of a new owner', async () => {
    const { svc, owners } = build({ a: 'OWNER', b: 'MEMBER' }, (rows) => rows.set('a', 'MEMBER').set('b', 'OWNER'));
    await expect(svc.updateMemberRole('t1', 'a', 'b', 'ADMIN')).rejects.toBeInstanceOf(ConflictException);
    expect(owners()).toEqual(['b']);
  });
});

describe('the team a person works in', () => {
  const prismaWith = (memberOf: string[], active: string | null = 'old') => ({
    user: { findUnique: jest.fn(async () => ({ activeTeamId: active })) },
    teamMember: {
      findUnique: jest.fn(async ({ where }: any) => (memberOf.includes(where.teamId_userId.teamId) ? { teamId: where.teamId_userId.teamId } : null)),
      findFirst: jest.fn(async () => (memberOf[0] ? { teamId: memberOf[0] } : null)),
    },
    project: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
  });

  it('is the chosen one only while they belong to it', async () => {
    expect(await activeTeamOf(prismaWith(['mine', 'old']) as any, 'u')).toBe('old');
    expect(await activeTeamOf(prismaWith(['mine']) as any, 'u')).toBe('mine');
    expect(await activeTeamOf(prismaWith([]) as any, 'u')).toBeNull();
    expect(await activeTeamOf(prismaWith(['mine'], null) as any, 'u')).toBe('mine');
  });

  it('the AI panel reads and bills nothing of a team they were removed from', async () => {
    const prisma = prismaWith(['mine']);
    const entitlements = { assertTeamCanUseAi: jest.fn() };
    const svc: any = new AiService({ get: (k: string) => (k === 'openai.apiKey' ? 'sk-test' : undefined) } as any, prisma as any, { retrieveContext: async () => '' } as any, entitlements as any);
    await svc.prepareChat('u', 'List my projects', [], {});
    expect(entitlements.assertTeamCanUseAi).toHaveBeenCalledWith('mine');
    expect(JSON.stringify(prisma.project.findMany.mock.calls)).not.toContain('old');
    expect(JSON.stringify(prisma.project.findMany.mock.calls)).toContain('mine');
  });
});

describe('the address of a new team', () => {
  it('is never empty, whatever the script of its name', async () => {
    const create = jest.fn(async ({ data }: any) => ({ id: 't', ...data }));
    const prisma: any = { team: { findUnique: async () => null, create }, user: { findUnique: async () => ({ email: 'a@b.c' }) } };
    const svc: any = new TeamsService(prisma, {} as any, {} as any, {} as any, { createFreeSubscription: jest.fn() } as any, {} as any, {} as any);
    svc.ensureDefaultRolePermissions = jest.fn();
    await svc.create('日本', 'u', { paidCheckoutFollows: true });
    expect(create.mock.calls[0][0].data.slug).toMatch(/^team-[a-z0-9]{8}$/);
  });
});
