import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TeamsService } from './teams.service';

/**
 * Two invites for the same address sent at the same moment (a double click, a retried request,
 * a test running in parallel) both found no invite and both created one: the second hit the
 * unique index and the route answered 500. It is the same "invite already pending" 409 as a
 * sequential repeat.
 */

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed on the fields: (`team_id`,`invited_email`)', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

function build(registered: boolean) {
  const prisma = {
    teamMember: {
      findUnique: jest.fn(async ({ where }: any) => (where.teamId_userId.userId === 'owner1' ? { role: 'OWNER' } : null)),
      findMany: jest.fn(async () => []),
    },
    user: {
      findFirst: jest.fn(async () => (registered ? { id: 'u2', email: 'ada@example.com', firstName: 'Ada', lastName: null } : null)),
      findUnique: jest.fn(async () => ({ email: 'owner@example.com', firstName: 'O', lastName: null })),
    },
    team: { findUnique: jest.fn(async () => ({ name: 'Acme' })) },
    teamInvite: {
      findUnique: jest.fn(async () => null),
      create: jest.fn().mockResolvedValueOnce({ id: 'inv-1' }).mockRejectedValueOnce(uniqueViolation()),
      update: jest.fn(),
    },
  };
  const email = { sendTeamInvite: jest.fn(async () => undefined) };
  const quota = { assertCanInviteMember: jest.fn(async () => undefined) };
  const realtime = { publish: jest.fn(async () => undefined) };
  const svc = new TeamsService(prisma as any, email as any, quota as any, {} as any, {} as any, realtime as any, {} as any);
  return { svc, prisma, email };
}

describe('TeamsService.sendInvite concurrent repeats', () => {
  it.each([
    ['an address without an account', false],
    ['a registered account', true],
  ])('answers 409 instead of 500 for the second of two simultaneous invites to %s', async (_label, registered) => {
    const { svc, email } = build(registered);
    const [first, second] = await Promise.allSettled([
      svc.sendInvite('team1', 'owner1', 'ada@example.com'),
      svc.sendInvite('team1', 'owner1', 'ada@example.com'),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    const err = (second as PromiseRejectedResult).reason;
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getStatus()).toBe(409);
    expect(err.message).toMatch(/Invite already pending/);
    // Only the invite that was stored is mailed.
    expect(email.sendTeamInvite).toHaveBeenCalledTimes(1);
  });

  it('still answers 500 for a database error that is not a duplicate', async () => {
    const { svc, prisma } = build(false);
    prisma.teamInvite.create.mockReset().mockRejectedValue(new Error('connection reset'));
    await expect(svc.sendInvite('team1', 'owner1', 'ada@example.com')).rejects.toThrow('connection reset');
  });
});
