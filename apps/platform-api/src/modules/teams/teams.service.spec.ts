import { TeamsService } from './teams.service';

/**
 * The /api/teams list shape is what the SDK, the CLI and the dashboard
 * switcher read. Organizations add fields to it; they must never rename or
 * drop one.
 */
describe('TeamsService.findAllForUser', () => {
  const membership = {
    role: 'ADMIN',
    team: {
      id: 't1',
      name: 'Acme',
      slug: 'acme',
      personalForUserId: null,
      requireMfa: false,
      publicId: 'bbjhvprglckpgrhazpvx',
      kind: 'COMPANY',
      subscription: { plan: { name: 'pro', displayName: 'Pro', priceMonthly: 2000 } },
      _count: { members: 3, projects: 2 },
    },
  };

  function makeService(rows: unknown[]) {
    const prisma = { teamMember: { findMany: jest.fn().mockResolvedValue(rows) } };
    return new TeamsService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  }

  it('keeps every field older clients read, in the same shape', async () => {
    const [row] = await makeService([membership]).findAllForUser('u1');
    expect(row).toMatchObject({
      id: 't1',
      name: 'Acme',
      slug: 'acme',
      isPersonal: false,
      role: 'ADMIN',
      memberCount: 3,
      projectCount: 2,
      requireMfa: false,
    });
  });

  it('adds the organization fields', async () => {
    const [row] = await makeService([membership]).findAllForUser('u1');
    expect(row.publicId).toBe('bbjhvprglckpgrhazpvx');
    expect(row.kind).toBe('COMPANY');
    expect(row.plan).toEqual({ name: 'pro', displayName: 'Pro', priceMonthly: 2000 });
  });

  it('reports a free plan with a price of 0 so the dashboard can tell it from a paid one', async () => {
    const free = { ...membership, team: { ...membership.team, subscription: { plan: { name: 'free', displayName: 'Free', priceMonthly: 0 } } } };
    const [row] = await makeService([free]).findAllForUser('u1');
    expect(row.plan).toEqual({ name: 'free', displayName: 'Free', priceMonthly: 0 });
  });

  it('reports no plan rather than failing when a team has no subscription', async () => {
    const [row] = await makeService([{ ...membership, team: { ...membership.team, subscription: null } }]).findAllForUser('u1');
    expect(row.plan).toBeNull();
  });
});

describe('TeamsService.create', () => {
  function makeService(existingSlug: boolean) {
    const prisma = {
      team: {
        findUnique: jest.fn().mockResolvedValue(existingSlug ? { id: 'other' } : null),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 't-new', ...data })),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ email: 'o@example.com' }) },
      teamMember: { count: jest.fn().mockResolvedValue(0) },
      teamRolePermission: { upsert: jest.fn().mockResolvedValue({}) },
    };
    const billing = { createFreeSubscription: jest.fn().mockResolvedValue({}) };
    const service = new TeamsService(prisma as any, {} as any, {} as any, {} as any, billing as any, {} as any, {} as any);
    return { service, prisma };
  }

  it('gives a new team a public id and the requested kind', async () => {
    const { service, prisma } = makeService(false);
    await service.create('Acme Agency', 'u1', { kind: 'AGENCY' });
    const data = prisma.team.create.mock.calls[0][0].data;
    expect(data.slug).toBe('acme-agency');
    expect(data.kind).toBe('AGENCY');
    expect(data.publicId).toMatch(/^[a-z0-9]{20}$/);
    expect(data.organizationMigratedAt).toBeInstanceOf(Date);
  });

  it('still 409s on a slug collision for /teams, and suffixes for organizations', async () => {
    await expect(makeService(true).service.create('Acme', 'u1')).rejects.toThrow('Team name already taken');

    const { service, prisma } = makeService(true);
    await service.create('Acme', 'u1', { suffixOnCollision: true });
    expect(prisma.team.create.mock.calls[0][0].data.slug).toMatch(/^acme-[a-z0-9]{4}$/);
  });
});

describe('TeamsService.create: one free organization per person', () => {
  function makeService(ownedFree: number, role = 'USER') {
    const prisma = {
      team: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 't-new', ...data })),
      },
      user: { findUnique: jest.fn().mockResolvedValue({ email: 'o@example.com', role }) },
      teamMember: { count: jest.fn().mockResolvedValue(ownedFree) },
      teamRolePermission: { upsert: jest.fn().mockResolvedValue({}) },
    };
    const billing = { createFreeSubscription: jest.fn().mockResolvedValue({}) };
    const service = new TeamsService(prisma as any, {} as any, {} as any, {} as any, billing as any, {} as any, {} as any);
    return { service, prisma };
  }

  it('refuses a second free organization with a clear code, and creates nothing', async () => {
    const { service, prisma } = makeService(1);
    await expect(service.create('Second', 'u1')).rejects.toMatchObject({
      response: { code: 'free_organization_limit' },
    });
    expect(prisma.team.create).not.toHaveBeenCalled();
  });

  it('counts only organizations the user owns that are not on a paid plan', async () => {
    const { service, prisma } = makeService(0);
    await service.create('First', 'u1');
    const where = prisma.teamMember.count.mock.calls[0][0].where;
    expect(where.userId).toBe('u1');
    expect(where.role).toBe('OWNER');
    expect(where.team.NOT.subscription.is.plan.is.priceMonthly.gt).toBe(0);
    expect(prisma.team.create).toHaveBeenCalledTimes(1);
  });

  it('lets an organization that goes straight to a paid checkout through', async () => {
    const { service, prisma } = makeService(1);
    await service.create('Paid one', 'u1', { paidCheckoutFollows: true });
    expect(prisma.teamMember.count).not.toHaveBeenCalled();
    expect(prisma.team.create).toHaveBeenCalledTimes(1);
  });

  it('does not limit a platform ROOT user', async () => {
    const { service, prisma } = makeService(5, 'ROOT');
    await service.create('Ops', 'root1');
    expect(prisma.team.create).toHaveBeenCalledTimes(1);
  });
});

describe('TeamsService.listTeamInvites / leaveTeam', () => {
  function makeService(memberRole: string, invites: unknown[] = []) {
    const prisma = {
      teamMember: {
        findUnique: jest.fn().mockResolvedValue({ role: memberRole }),
        findMany: jest.fn().mockResolvedValue([{ userId: 'u-boran', user: { email: 'Boran@Example.com' } }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      teamInvite: { findMany: jest.fn().mockResolvedValue(invites) },
    };
    const usage = { decrementMemberCount: jest.fn().mockResolvedValue(undefined) };
    const realtime = { publish: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsService(prisma as any, {} as any, {} as any, usage as any, {} as any, realtime as any, {} as any);
    return { service, prisma };
  }

  it('does not list an invite whose person is already a member', async () => {
    const { service } = makeService('OWNER', [
      { id: 'i1', invitedUserId: null, invitedEmail: 'boran@example.com', invitedUser: null },
      { id: 'i2', invitedUserId: 'u-boran', invitedEmail: null, invitedUser: { id: 'u-boran', email: 'boran@example.com' } },
      { id: 'i3', invitedUserId: null, invitedEmail: 'new@example.com', invitedUser: null, createdAt: new Date() },
      {
        id: 'i4', invitedUserId: null, invitedEmail: 'old@example.com', invitedUser: null,
        createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      },
    ]);
    const list = await service.listTeamInvites('t1', 'u1');
    expect(list.map((i: any) => i.id)).toEqual(['i3', 'i4']);
    expect(list[0].invitedUser).toEqual({ id: null, email: 'new@example.com' });
    expect(list.map((i: any) => i.expired)).toEqual([false, true]);
  });

  it('lets a member leave, but not the owner', async () => {
    const member = makeService('MEMBER');
    await expect(member.service.leaveTeam('t1', 'u2')).resolves.toEqual({ message: 'You left the team' });
    expect(member.prisma.teamMember.deleteMany).toHaveBeenCalledWith({ where: { teamId: 't1', userId: 'u2', role: { not: 'OWNER' } } });

    const owner = makeService('OWNER');
    await expect(owner.service.leaveTeam('t1', 'u1')).rejects.toThrow('Transfer ownership');
    expect(owner.prisma.teamMember.deleteMany).not.toHaveBeenCalled();
  });
});

describe('TeamsService.listMembers avatar payload (#150)', () => {
  function makeService(avatars: Array<string | null>) {
    const rows = avatars.map((avatarUrl, i) => ({
      role: 'MEMBER',
      createdAt: new Date(),
      user: { id: `u${i}`, email: `u${i}@x.io`, firstName: 'A', lastName: 'B', avatarUrl },
    }));
    const prisma = { teamMember: { findMany: jest.fn().mockResolvedValue(rows) } };
    const svc = new TeamsService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    (svc as any).assertMember = jest.fn().mockResolvedValue(undefined);
    return svc;
  }

  it('omits embedded data: URIs but keeps real URLs', async () => {
    const big = 'data:image/png;base64,' + 'A'.repeat(90000);
    const out = await makeService([big, 'https://cdn.example/a.png', null]).listMembers('t1', 'u0');
    expect(out.map((m) => m.avatarUrl)).toEqual([null, 'https://cdn.example/a.png', null]);
    expect(JSON.stringify(out).length).toBeLessThan(2000);
  });
});

/**
 * #426: an account sees and accepts only the invites addressed to it (its id, or its own email
 * for an email-only invite), never an expired one, and the listed "invite email" is the address
 * the invite went to, never the inviter's.
 */
describe('TeamsService invites (#426)', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const inviter = { firstName: 'Faruk', lastName: null, email: 'owner@example.com' };

  function makeService(opts: { userEmail?: string; invite?: any; rows?: any[]; member?: boolean } = {}) {
    const tx = {
      teamInvite: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      teamMember: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue({ email: opts.userEmail ?? 'invitee@example.com' }) },
      teamInvite: {
        findMany: jest.fn().mockResolvedValue(opts.rows ?? []),
        findFirst: jest.fn().mockResolvedValue(opts.invite ?? null),
        update: jest.fn().mockResolvedValue({}),
      },
      teamMember: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(opts.member ? { role: 'MEMBER' } : null),
      },
      $transaction: jest.fn().mockImplementation(async (fn: any) => fn(tx)),
    };
    const usage = { incrementMemberCount: jest.fn().mockResolvedValue(undefined) };
    const realtime = { publish: jest.fn().mockResolvedValue(undefined) };
    const quota = { assertCanJoinTeam: jest.fn().mockResolvedValue(undefined) };
    const service = new TeamsService(prisma, {} as any, quota as any, usage as any, {} as any, realtime as any, {} as any);
    return { service, prisma, tx, quota };
  }

  it('lists by the account id or by its own email for unlinked email invites, and never expired ones', async () => {
    const { service, prisma } = makeService({ userEmail: 'Invitee@Example.com' });
    await service.listPendingInvites('u1');
    const where = prisma.teamInvite.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('PENDING');
    expect(where.OR).toEqual([
      { invitedUserId: 'u1' },
      { invitedUserId: null, invitedEmail: { equals: 'invitee@example.com', mode: 'insensitive' } },
    ]);
    const since: Date = where.createdAt.gt;
    expect(Math.abs(since.getTime() - (Date.now() - 7 * DAY))).toBeLessThan(5000);
  });

  it("shows the address the invite was sent to, not the inviter's", async () => {
    const createdAt = new Date();
    const { service } = makeService({
      rows: [
        {
          id: 'i1', teamId: 't1', createdAt, invitedEmail: null,
          invitedUser: { email: 'invitee@example.com' },
          team: { id: 't1', name: 'Acme', slug: 'acme' }, invitedBy: inviter,
        },
      ],
    });
    const [row] = await service.listPendingInvites('u1');
    expect(row.invitedEmail).toBe('invitee@example.com');
    expect(row.invitedByEmail).toBe('owner@example.com');
    expect(new Date(row.expiresAt).getTime()).toBe(createdAt.getTime() + 7 * DAY);
  });

  it('hides invites to an organization the account already belongs to', async () => {
    const { service, prisma } = makeService({
      rows: [
        {
          id: 'i1', teamId: 't1', createdAt: new Date(), invitedEmail: null,
          invitedUser: { email: 'invitee@example.com' },
          team: { id: 't1', name: 'Acme', slug: 'acme' }, invitedBy: inviter,
        },
      ],
    });
    prisma.teamMember.findMany.mockResolvedValue([{ teamId: 't1' }]);
    await expect(service.listPendingInvites('u1')).resolves.toEqual([]);
  });

  it('accepts only within the account scope', async () => {
    const { service, prisma } = makeService();
    await expect(service.acceptInvite('i-other', 'u1')).rejects.toThrow('Invite not found');
    const where = prisma.teamInvite.findFirst.mock.calls[0][0].where;
    expect(where.id).toBe('i-other');
    expect(where.status).toBe('PENDING');
    expect(where.OR).toContainEqual({ invitedUserId: 'u1' });
    expect(JSON.stringify(where)).not.toContain('invitedById');
  });

  it('refuses an expired invite on accept', async () => {
    const { service, prisma } = makeService({
      invite: { id: 'i1', teamId: 't1', invitedUserId: 'u1', createdAt: new Date(Date.now() - 8 * DAY) },
    });
    await expect(service.acceptInvite('i1', 'u1')).rejects.toThrow(/expired/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('links an email-only invite to the accepting account and adds the member once', async () => {
    const { service, tx } = makeService({
      invite: { id: 'i1', teamId: 't1', invitedUserId: null, invitedEmail: 'invitee@example.com', createdAt: new Date() },
    });
    await expect(service.acceptInvite('i1', 'u1')).resolves.toEqual({ message: 'Invite accepted' });
    expect(tx.teamInvite.updateMany).toHaveBeenCalledWith({
      where: { id: 'i1', status: 'PENDING' },
      data: { status: 'ACCEPTED', invitedUserId: 'u1' },
    });
    expect(tx.teamMember.create).toHaveBeenCalledWith({ data: { teamId: 't1', userId: 'u1', role: 'MEMBER' } });
  });

  it('keeps the invite pending when the organization has no free seat', async () => {
    const { service, prisma, quota } = makeService({
      invite: { id: 'i1', teamId: 't1', invitedUserId: 'u1', createdAt: new Date() },
    });
    quota.assertCanJoinTeam.mockRejectedValue(new Error('organization is full'));
    await expect(service.acceptInvite('i1', 'u1')).rejects.toThrow('organization is full');
    expect(quota.assertCanJoinTeam).toHaveBeenCalledWith('t1');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.teamInvite.update).not.toHaveBeenCalled();
  });

  it('does not add a membership when the invite was accepted concurrently', async () => {
    const { service, tx } = makeService({
      invite: { id: 'i1', teamId: 't1', invitedUserId: 'u1', createdAt: new Date() },
    });
    tx.teamInvite.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.acceptInvite('i1', 'u1')).rejects.toThrow('Invite not found');
    expect(tx.teamMember.create).not.toHaveBeenCalled();
  });
});
