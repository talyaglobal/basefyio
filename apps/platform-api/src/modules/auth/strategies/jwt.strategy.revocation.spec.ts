import { UnauthorizedException } from '@nestjs/common';
import { JwtStrategy, REVOCATION_LOOKUP_TIMEOUT_MS, revocationCheckEnabled } from './jwt.strategy';
import { KeycloakAdminService } from '../keycloak-admin.service';

/** SEC-61: access tokens of ended dashboard sessions are refused at once, on every pod. */

/** One Redis shared by every API pod. */
function sharedRedis() {
  const data = new Map<string, string>();
  const durable = {
    get: jest.fn(async (k: string) => data.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => {
      data.set(k, v);
    }),
  };
  return { redis: { durable: () => durable } as any, durable };
}

function pod(redis: any, env: Record<string, string> = {}) {
  const config = { get: (k: string) => env[k] ?? (k === 'keycloak.url' ? 'http://kc.invalid' : undefined) };
  const prisma = { user: { findUnique: jest.fn(async () => null) } };
  const s = new JwtStrategy(config as any, prisma as any, redis);
  const warn = jest.spyOn((s as any).logger, 'warn').mockImplementation(() => undefined);
  return { s, warn };
}

/** The API pod that ends sessions, with Keycloak answering like a real server. */
function endingPod(redis: any, online: string[], offline: string[]) {
  const values: Record<string, string> = {
    platformKeycloakClientId: 'basefyio-platform',
    'keycloak.adminClientId': 'admin-cli',
    'keycloak.adminUser': 'admin',
  };
  const kc = new KeycloakAdminService({ get: (k: string) => values[k] } as any, redis);
  (kc as any).client = {
    users: {
      findOne: jest.fn(async ({ id }: { id: string }) => ({ id, username: 'someone@example.test' })),
      listSessions: jest.fn(async () => online.map((id) => ({ id }))),
      listConsents: jest.fn(async () => []),
      listOfflineSessions: jest.fn(async ({ clientId }: { clientId: string }) =>
        clientId === 'uuid-admin-cli' ? offline.map((id) => ({ id })) : [],
      ),
      logout: jest.fn(async () => undefined),
    },
    clients: { find: jest.fn(async ({ clientId }: { clientId: string }) => [{ id: `uuid-${clientId}`, clientId }]) },
    realms: {
      deleteSession: jest.fn(async () => undefined),
      findOne: jest.fn(async () => ({ accessTokenLifespan: 1800 })),
    },
  };
  (kc as any).adminClientValidUntil = Number.MAX_SAFE_INTEGER;
  return kc;
}

const token = (sid: string | undefined, iat = 1_000) => ({ sub: 'kc-1', email: 'a@example.test', iat, ...(sid ? { sid } : {}) });

describe('JwtStrategy refuses tokens of ended sessions (SEC-61)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keep mode: other and CLI sessions are refused on every pod, the kept session is accepted', async () => {
    const { redis } = sharedRedis();
    await endingPod(redis, ['current', 'laptop'], ['cli']).endPlatformUserSessions('kc-1', { keepSessionId: 'current' });
    for (const { s } of [pod(redis), pod(redis)]) {
      await expect(s.validate(token('laptop'))).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(s.validate(token('cli'))).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(s.validate(token('current'))).resolves.toMatchObject({ sub: 'kc-1', sid: 'current' });
    }
  });

  it('end-all mode: every earlier session is refused, a sign-in right after (same second) is accepted', async () => {
    const { redis } = sharedRedis();
    const nowSeconds = Math.floor(Date.now() / 1000);
    await endingPod(redis, ['current', 'laptop'], ['cli']).endPlatformUserSessions('kc-1');
    const { s } = pod(redis);
    for (const sid of ['current', 'laptop', 'cli']) {
      await expect(s.validate(token(sid))).rejects.toBeInstanceOf(UnauthorizedException);
    }
    // The e-mail reset's automatic sign-in: a new session, issued in the same second or later.
    await expect(s.validate(token('fresh', nowSeconds))).resolves.toMatchObject({ sid: 'fresh' });
  });

  it('one Redis read per request', async () => {
    const { redis, durable } = sharedRedis();
    const { s } = pod(redis);
    await s.validate(token('a'));
    expect(durable.get).toHaveBeenCalledTimes(1);
  });

  it('Redis failing: the token is admitted and the warning is rate limited', async () => {
    const { redis, durable } = sharedRedis();
    durable.get.mockRejectedValue(new Error('ECONNREFUSED'));
    const { s, warn } = pod(redis);
    await expect(s.validate(token('a'))).resolves.toMatchObject({ sub: 'kc-1' });
    await expect(s.validate(token('b'))).resolves.toMatchObject({ sub: 'kc-1' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('Redis slow: the lookup is bounded and the token admitted; the timer is cleared', async () => {
    jest.useFakeTimers();
    const { redis, durable } = sharedRedis();
    durable.get.mockImplementation(() => new Promise<string | null>(() => undefined));
    const { s } = pod(redis);
    const verdict = s.validate(token('a'));
    await jest.advanceTimersByTimeAsync(REVOCATION_LOOKUP_TIMEOUT_MS);
    await expect(verdict).resolves.toMatchObject({ sub: 'kc-1' });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a fast answer leaves no timer behind', async () => {
    jest.useFakeTimers();
    const { redis } = sharedRedis();
    const { s } = pod(redis);
    await s.validate(token('a'));
    expect(jest.getTimerCount()).toBe(0);
  });

  it('kill switch: PLATFORM_SESSION_REVOCATION_CHECK=off skips the lookup', async () => {
    const { redis, durable } = sharedRedis();
    await endingPod(redis, ['laptop'], []).endPlatformUserSessions('kc-1');
    const { s } = pod(redis, { PLATFORM_SESSION_REVOCATION_CHECK: 'off' });
    await expect(s.validate(token('laptop'))).resolves.toMatchObject({ sid: 'laptop' });
    expect(durable.get).not.toHaveBeenCalled();
    expect(revocationCheckEnabled(undefined)).toBe(true);
    expect(revocationCheckEnabled('on')).toBe(true);
    for (const v of ['off', 'false', '0', 'no', ' OFF ']) expect(revocationCheckEnabled(v)).toBe(false);
  });

  it('without Redis the strategy behaves as before', async () => {
    const { s } = pod(undefined);
    await expect(s.validate(token('a'))).resolves.toMatchObject({ sub: 'kc-1' });
  });
});

describe('the refusal reaches the client as 401', () => {
  it('JwtAuthGuard passes the strategy\'s UnauthorizedException through', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { JwtAuthGuard } = require('../../../common/guards/jwt-auth.guard');
    const guard = new JwtAuthGuard();
    expect(() => guard.handleRequest(new UnauthorizedException('Session ended'), false, undefined, {} as any)).toThrow(
      UnauthorizedException,
    );
  });
});
