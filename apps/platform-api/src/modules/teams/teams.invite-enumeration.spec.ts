import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TeamsService } from './teams.service';

/**
 * QA #632: the invite answer told whether an address had an account (an extra "after signing
 * up" sentence for one that had none), and cancelling an invite id that does not exist said 200.
 */
function build(opts: { registered: boolean; pending?: boolean; deleted?: number }) {
  const prisma = {
    teamMember: {
      findUnique: jest.fn(async ({ where }: any) => (where.teamId_userId.userId === 'owner1' ? { role: 'OWNER' } : null)),
      findMany: jest.fn(async () => []),
    },
    user: {
      findFirst: jest.fn(async () => (opts.registered ? { id: 'u2', email: 'Ada@Example.com', firstName: 'Ada', lastName: null } : null)),
      findUnique: jest.fn(async () => ({ email: 'owner@example.com', firstName: 'O', lastName: null })),
    },
    team: { findUnique: jest.fn(async () => ({ name: 'Acme' })) },
    teamInvite: {
      findUnique: jest.fn(async () => (opts.pending ? { id: 'i', status: 'PENDING', createdAt: new Date() } : null)),
      create: jest.fn(async () => ({ id: 'inv-1' })),
      update: jest.fn(),
      deleteMany: jest.fn(async () => ({ count: opts.deleted ?? 0 })),
    },
  };
  const realtime = { publish: jest.fn(async () => undefined) };
  const svc = new TeamsService(
    prisma as any,
    { sendTeamInvite: jest.fn(async () => undefined) } as any,
    { assertCanInviteMember: jest.fn(async () => undefined) } as any,
    {} as any,
    {} as any,
    realtime as any,
    {} as any,
  );
  return { svc, prisma, realtime };
}

describe('team invites do not reveal whether an address has an account (#632)', () => {
  it('answers the same for an address with and without an account', async () => {
    const withAccount = await build({ registered: true }).svc.sendInvite('team1', 'owner1', 'ada@example.com');
    const without = await build({ registered: false }).svc.sendInvite('team1', 'owner1', 'ada@example.com');
    expect(withAccount).toEqual(without);
    expect(withAccount.message).not.toMatch(/signing up/);
  });

  it('echoes the address as typed, not the stored account spelling', async () => {
    const res = await build({ registered: true }).svc.sendInvite('team1', 'owner1', ' ADA@example.com ');
    expect(res.message).toContain('ada@example.com');
    expect(res.message).not.toContain('Ada@Example.com');
  });

  it('the realtime event the team receives is keyed by the address, not the account id', async () => {
    const { svc, realtime } = build({ registered: true });
    await svc.sendInvite('team1', 'owner1', 'ada@example.com');
    const event = (realtime.publish.mock.calls[0] as any[])[0];
    expect(event.entityId).toBe('team1:ada@example.com');
    expect(JSON.stringify(event.payload)).not.toContain('u2');
  });

  it('a pending invite is the same 409 text either way', async () => {
    const a = await build({ registered: true, pending: true }).svc.sendInvite('team1', 'owner1', 'ada@example.com').catch((e) => e);
    const b = await build({ registered: false, pending: true }).svc.sendInvite('team1', 'owner1', 'ada@example.com').catch((e) => e);
    expect(a).toBeInstanceOf(ConflictException);
    expect(b).toBeInstanceOf(ConflictException);
    expect(a.message).toBe(b.message);
  });

  it('a name that is not an email address is a 400 that looks nothing up', async () => {
    const { svc } = build({ registered: false });
    const err = await svc.sendInvite('team1', 'owner1', 'somebody').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).not.toMatch(/No account/);
  });
});

describe('cancelInvite (#632)', () => {
  it('is 404 for an id that names no pending invite of the team, and publishes nothing', async () => {
    const { svc, realtime } = build({ registered: false, deleted: 0 });
    await expect(svc.cancelInvite('team1', 'nope', 'owner1')).rejects.toBeInstanceOf(NotFoundException);
    expect(realtime.publish).not.toHaveBeenCalled();
  });

  it('cancels a pending invite', async () => {
    const { svc } = build({ registered: false, deleted: 1 });
    await expect(svc.cancelInvite('team1', 'inv-1', 'owner1')).resolves.toEqual({ message: 'Invite cancelled' });
  });
});
