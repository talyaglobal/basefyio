jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));

import 'reflect-metadata';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { BadRequestException, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { defer, firstValueFrom } from 'rxjs';
import { AuthController } from './auth.controller';
import { REFRESH_KNOWN_TTL_S, REFRESH_PER_IP, REFRESH_PER_TOKEN, REFRESH_REFUSED_PER_IP, RefreshLimitInterceptor } from './refresh-limit.interceptor';

/** What is left of each counter's window, so a 429 shows which one answered. */
const LEFT: Record<string, number> = { refused: 41, ip: 42, token: 43 };

function build() {
  const counts = new Map<string, number>();
  const known = new Map<string, number>();
  const client = {
    exists: async (k: string) => (known.has(k) ? 1 : 0),
    set: async (k: string, _v: string, _ex: string, ttl: number) => void known.set(k, ttl),
    del: async (k: string) => void known.delete(k),
    eval: async (script: string, _n: number, k: string) => {
      const n = counts.get(k) ?? 0;
      const next = script.includes('DECR') ? Math.max(0, n - 1) : n + 1;
      counts.set(k, next);
      return next;
    },
    ttl: async (k: string) => LEFT[k.split(':')[2]],
  };
  const limit = new RefreshLimitInterceptor({ getClient: () => client } as any);
  let calls = 0;
  /** The status of one refresh: 201 is let through and answered. */
  const refresh = async (token: unknown, opts: { ip?: string; fails?: Error; returns?: string; waits?: Promise<unknown>; by?: string } = {}) => {
    const req = { ip: opts.ip ?? '203.0.113.7', body: { refreshToken: token } };
    const context = { switchToHttp: () => ({ getRequest: () => req }) } as any;
    const handle = jest.fn(() =>
      defer(async () => {
        calls++;
        await opts.waits;
        if (opts.fails) throw opts.fails;
        return { refreshToken: opts.returns ?? token };
      }),
    );
    try {
      await firstValueFrom(limit.intercept(context, { handle } as any));
      return 201;
    } catch (err: any) {
      if (err.getStatus() === 429) {
        expect(handle).not.toHaveBeenCalled();
        // The answer of every rate limit, which the dashboard translates by its code.
        expect(err.getResponse()).toMatchObject({
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please try again later.',
          details: { retryAfterSeconds: opts.by ? LEFT[opts.by] : expect.any(Number) },
        });
      }
      return err.getStatus();
    }
  };
  const slots = (ip = '203.0.113.7') => counts.get(`rl:auth-refresh:refused:${ip}`) ?? 0;
  const fill = async () => {
    for (let i = 0; i < REFRESH_REFUSED_PER_IP; i++) await refresh(`junk-${i}`, refused);
  };
  return { refresh, counts, known, slots, fill, calls: () => calls, client };
}
const refused = { fails: new UnauthorizedException() };

describe('POST /auth/refresh limits', () => {
  it('is what the route uses', () => {
    expect(Reflect.getMetadata(INTERCEPTORS_METADATA, AuthController.prototype.refresh)).toEqual([RefreshLimitInterceptor]);
  });

  it('phones behind one carrier address do not use up a common 30 a minute', async () => {
    const { refresh } = build();
    for (let i = 0; i < 100; i++) expect(await refresh(`phone-${i}`)).toBe(201);
  });

  it('guessing is no easier than before: 30 refused tokens a minute from one address, then nothing', async () => {
    const { refresh } = build();
    expect(REFRESH_REFUSED_PER_IP).toBe(30);
    for (let i = 0; i < 30; i++) expect(await refresh(`guess-${i}`, refused)).toBe(401);
    expect(await refresh('guess-31', { ...refused, by: 'refused' })).toBe(429);
    expect(await refresh('good')).toBe(429);
    expect(await refresh('good', { ip: '198.51.100.9' })).toBe(201);
  });

  it('Keycloak being away does not count as a refused token', async () => {
    const { refresh } = build();
    for (let i = 0; i < 40; i++) expect(await refresh(`t-${i}`, { fails: new ServiceUnavailableException() })).toBe(503);
    expect(await refresh('good')).toBe(201);
  });

  it('one token: 30 a minute, from any address, and it is not stored readable', async () => {
    const { refresh, counts, known } = build();
    for (let i = 0; i < REFRESH_PER_TOKEN; i++) expect(await refresh('looping', { ip: `198.51.100.${i}` })).toBe(201);
    expect(await refresh('looping', { ip: '192.0.2.1', by: 'token' })).toBe(429);
    expect(await refresh('another')).toBe(201);
    expect([...counts.keys(), ...known.keys()].join()).not.toContain('looping');
  });

  it('one address: a high ceiling', async () => {
    const { refresh } = build();
    for (let i = 0; i < REFRESH_PER_IP; i++) await refresh(`t-${i}`);
    expect(await refresh('one-more', { by: 'ip' })).toBe(429);
  });

  it('a burst of unknown tokens: no more than 30 reach Keycloak', async () => {
    const { refresh, slots, calls } = build();
    let answer = () => {};
    const waits = new Promise<void>((resolve) => (answer = resolve));
    const burst = Array.from({ length: 100 }, (_, i) => refresh(`junk-${i}`, { ...refused, waits }));
    await new Promise(setImmediate);
    expect(calls()).toBe(30);
    answer();
    const statuses = await Promise.all(burst);
    expect(statuses.filter((s) => s === 401)).toHaveLength(30);
    expect(statuses.filter((s) => s === 429)).toHaveLength(70);
    expect(slots()).toBe(30);
  });

  it('a token that worked, and the one it brought, pass while the address is full', async () => {
    const { refresh, fill, slots } = build();
    expect(await refresh('phone', { returns: 'phone-2' })).toBe(201);
    await fill();
    expect(await refresh('phone')).toBe(201);
    expect(await refresh('phone-2')).toBe(201);
    expect(await refresh('unknown', { by: 'refused' })).toBe(429);
    expect(slots()).toBe(30);
  });

  it.each([
    ['given back on success', undefined, 0],
    ['given back on 503', new ServiceUnavailableException(), 0],
    ['given back on an unexpected error', Object.assign(new Error('x'), { getStatus: () => 500 }), 0],
    ['kept on 401', new UnauthorizedException(), 1],
    ['kept on 400', new BadRequestException(), 1],
  ])('the slot is %s', async (_name, fails, left) => {
    const { refresh, slots } = build();
    await refresh('t', { fails });
    expect(slots()).toBe(left);
  });

  it('a missing token or one that is no string takes a slot too', async () => {
    const { refresh, slots, known } = build();
    for (const token of [undefined, '', 5, { a: 1 }]) await refresh(token, refused);
    expect(slots()).toBe(4);
    expect(known.size).toBe(0);
  });

  it('remembered for 7 days, renewed on success, forgotten on 401 but not on 503', async () => {
    const { refresh, known } = build();
    await refresh('t');
    const [key] = [...known.keys()];
    expect([...known]).toEqual([[key, REFRESH_KNOWN_TTL_S]]);
    known.set(key, 5);
    await refresh('t', { fails: new ServiceUnavailableException() });
    expect(known.get(key)).toBe(5);
    await refresh('t');
    expect(known.get(key)).toBe(7 * 24 * 60 * 60);
    await refresh('t', refused);
    expect(known.size).toBe(0);
  });

  it('a token over its own limit costs its address no slot', async () => {
    const { refresh, slots } = build();
    for (let i = 0; i < REFRESH_PER_TOKEN; i++) await refresh('looping', { ip: '198.51.100.1', fails: new ServiceUnavailableException() });
    expect(await refresh('looping', { by: 'token' })).toBe(429);
    expect(slots()).toBe(0);
  });

  it('Redis going away after Keycloak answered does not lose the new session', async () => {
    const { refresh, client } = build();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    client.set = async () => Promise.reject(new Error('down'));
    expect(await refresh('t')).toBe(201);
  });
});
