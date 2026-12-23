jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));

import 'reflect-metadata';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { firstValueFrom, of, throwError } from 'rxjs';
import { AuthController } from './auth.controller';
import { REFRESH_PER_IP, REFRESH_PER_TOKEN, REFRESH_REFUSED_PER_IP, RefreshLimitInterceptor } from './refresh-limit.interceptor';

function build() {
  const counts = new Map<string, number>();
  const client = {
    get: async (k: string) => (counts.has(k) ? String(counts.get(k)) : null),
    eval: async (_script: string, _n: number, k: string) => {
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts.get(k);
    },
    ttl: async () => 41,
  };
  const limit = new RefreshLimitInterceptor({ getClient: () => client } as any);
  /** The status of one refresh: 201 is let through and answered. */
  const refresh = async (token: string, opts: { ip?: string; fails?: Error } = {}) => {
    const req = { ip: opts.ip ?? '203.0.113.7', body: { refreshToken: token } };
    const context = { switchToHttp: () => ({ getRequest: () => req }) } as any;
    const handle = jest.fn(() => (opts.fails ? throwError(() => opts.fails) : of('tokens')));
    try {
      await firstValueFrom(limit.intercept(context, { handle } as any));
      return 201;
    } catch (err: any) {
      if (err.getStatus() === 429) {
        expect(handle).not.toHaveBeenCalled();
        // The answer of every rate limit, which the dashboard translates by its code.
        expect(err.getResponse()).toMatchObject({
          code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.', details: { retryAfterSeconds: 41 },
        });
      }
      return err.getStatus();
    }
  };
  return { refresh, counts };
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
    expect(await refresh('guess-31', refused)).toBe(429);
    expect(await refresh('good')).toBe(429);
    expect(await refresh('good', { ip: '198.51.100.9' })).toBe(201);
  });

  it('Keycloak being away does not count as a refused token', async () => {
    const { refresh } = build();
    for (let i = 0; i < 40; i++) expect(await refresh(`t-${i}`, { fails: new ServiceUnavailableException() })).toBe(503);
    expect(await refresh('good')).toBe(201);
  });

  it('one token: 30 a minute, from any address, and it is not stored readable', async () => {
    const { refresh, counts } = build();
    for (let i = 0; i < REFRESH_PER_TOKEN; i++) expect(await refresh('looping', { ip: `198.51.100.${i}` })).toBe(201);
    expect(await refresh('looping', { ip: '192.0.2.1' })).toBe(429);
    expect(await refresh('another')).toBe(201);
    expect([...counts.keys()].join()).not.toContain('looping');
  });

  it('one address: a high ceiling', async () => {
    const { refresh } = build();
    for (let i = 0; i < REFRESH_PER_IP; i++) await refresh(`t-${i}`);
    expect(await refresh('one-more')).toBe(429);
  });
});
