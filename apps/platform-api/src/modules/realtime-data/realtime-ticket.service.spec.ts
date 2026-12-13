import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { RealtimeTicketService, TICKET_TTL_SEC } from './realtime-ticket.service';
import type { ApiKeyPayload } from '../../common/guards/api-key.guard';

/** #433: a short-lived, single-use ticket instead of the access token in the stream URL. */
const user: ApiKeyPayload = { projectId: 'p1', role: 'anon', dbRole: 'authenticated', jwtClaims: { sub: 'u1', exp: 9 } };

function fakeRedis(ready = true) {
  const store = new Map<string, string>();
  return {
    store,
    isReady: jest.fn(() => ready),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getdel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
  };
}

describe('RealtimeTicketService', () => {
  afterEach(() => jest.useRealTimers());

  it('issues an opaque ticket kept in Redis for 60 s, redeemable once for its project', async () => {
    const redis = fakeRedis();
    const svc = new RealtimeTicketService(redis as any);
    const { ticket, expiresIn } = await svc.issue(user);
    expect(expiresIn).toBe(TICKET_TTL_SEC);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ticket).not.toContain('u1');
    expect(redis.set).toHaveBeenCalledWith(`rt:tk:${ticket}`, expect.any(String), 60);
    await expect(svc.redeem(ticket, 'p1')).resolves.toEqual({ projectId: 'p1', dbRole: 'authenticated', jwtClaims: user.jwtClaims });
    await expect(svc.redeem(ticket, 'p1')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a ticket for another project, a malformed one, and issuing without a signed-in user', async () => {
    const svc = new RealtimeTicketService(fakeRedis() as any);
    const { ticket } = await svc.issue(user);
    await expect(svc.redeem(ticket, 'p2')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(svc.redeem('short', 'p1')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(svc.issue({ projectId: 'p1', role: 'anon', dbRole: 'anon' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('without Redis keeps tickets in memory, and they expire', async () => {
    jest.useFakeTimers();
    const svc = new RealtimeTicketService(fakeRedis(false) as any);
    const a = await svc.issue(user);
    await expect(svc.redeem(a.ticket, 'p1')).resolves.toMatchObject({ projectId: 'p1' });
    const b = await svc.issue(user);
    jest.advanceTimersByTime(61_000);
    await expect(svc.redeem(b.ticket, 'p1')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
