import { Logger } from '@nestjs/common';
import {
  KeycloakUnavailableError,
  globalKeycloakBreaker,
  guardKeycloakAdminClient,
  guardedKeycloakCall,
  isKeycloakCircuitClosed,
  isKeycloakUnavailable,
  keycloakAdminRequestOptions,
  keycloakBreaker,
  keycloakBreakerCount,
  keycloakCallFor,
  optionalKeycloakLookup,
  registerKeycloakBaseUrl,
  resetKeycloakResilienceForTests,
  rethrowIfKeycloakDown,
  withKeycloakDeadline,
  withLongKeycloakTimeout,
} from './keycloak-resilience';

/**
 * Per-realm breakers, the global breaker, the bounded registry, per-operation timeouts and the
 * request deadline.
 */

const ENV_KEYS = [
  'KEYCLOAK_BREAKER_ENABLED',
  'KEYCLOAK_TIMEOUT_AUTH_MS',
  'KEYCLOAK_TIMEOUT_ADMIN_MS',
  'KEYCLOAK_BREAKER_MAX_INFLIGHT',
  'KEYCLOAK_BREAKER_MAX_INFLIGHT_TOTAL',
  'KEYCLOAK_BREAKER_MAX_REALMS',
  'KEYCLOAK_TIMEOUT_LONG_ADMIN_MS',
  'KEYCLOAK_TIMEOUT_OPTIONAL_MS',
  'KEYCLOAK_BREAKER_FAILURES',
];

const never = () => new Promise<never>(() => undefined);
const refused = () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));

describe('keycloak-resilience: realms, global breaker, deadlines', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    for (const k of ENV_KEYS) delete process.env[k];
    resetKeycloakResilienceForTests();
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetKeycloakResilienceForTests();
  });

  /** `n` calls for `realm` that hang until the auth timeout. */
  async function timeouts(realm: string, n: number) {
    const calls = Array.from({ length: n }, () => guardedKeycloakCall('auth', never, { realm }).catch((e) => e));
    await jest.advanceTimersByTimeAsync(8_000);
    return Promise.all(calls);
  }

  /** One hanging call per entry (a realm listed twice gets two), all at the same time. */
  async function timeoutsAcross(realms: string[]) {
    const calls = realms.map((realm) => guardedKeycloakCall('auth', never, { realm }).catch((e) => e));
    await jest.advanceTimersByTimeAsync(8_000);
    return Promise.all(calls);
  }

  describe('per-realm breakers', () => {
    it('5 timeouts on realm A open A only: realm B and master keep working', async () => {
      await timeouts('realm-a', 5);
      expect(keycloakBreaker('auth', 'realm-a').state).toBe('open');
      expect(globalKeycloakBreaker().state).toBe('closed');

      const a = jest.fn(async () => 'a');
      expect((await guardedKeycloakCall('auth', a, { realm: 'realm-a' }).catch((e) => e)).reason).toBe('circuit_open');
      expect(a).not.toHaveBeenCalled();

      await expect(guardedKeycloakCall('auth', async () => 'b', { realm: 'realm-b' })).resolves.toBe('b');
      await expect(guardedKeycloakCall('auth', async () => 'm', { realm: 'master' })).resolves.toBe('m');
      expect(isKeycloakCircuitClosed('auth', 'realm-b')).toBe(true);
      expect(isKeycloakCircuitClosed('auth', 'master')).toBe(true);
    });

    it('the per-realm cap is per realm: a realm at its cap does not stop another', async () => {
      process.env.KEYCLOAK_BREAKER_MAX_INFLIGHT = '2';
      const held = [1, 2].map(() => guardedKeycloakCall('auth', never, { realm: 'busy' }).catch((e) => e));
      expect((await guardedKeycloakCall('auth', never, { realm: 'busy' }).catch((e) => e)).reason).toBe('saturated');
      await expect(guardedKeycloakCall('auth', async () => 'ok', { realm: 'quiet' })).resolves.toBe('ok');
      await jest.advanceTimersByTimeAsync(8_000);
      await Promise.all(held);
    });

    it('the class-wide cap counts project realms only, never master', async () => {
      process.env.KEYCLOAK_BREAKER_MAX_INFLIGHT_TOTAL = '3';
      const held = ['r1', 'r2', 'r3'].map((realm) => guardedKeycloakCall('auth', never, { realm }).catch((e) => e));
      expect((await guardedKeycloakCall('auth', never, { realm: 'r4' }).catch((e) => e)).reason).toBe('saturated');
      await expect(guardedKeycloakCall('auth', async () => 'm', { realm: 'master' })).resolves.toBe('m');
      await jest.advanceTimersByTimeAsync(8_000);
      await Promise.all(held);
    });
  });

  describe('global breaker', () => {
    it('one timeout on each of 3 realms does not open it', async () => {
      await timeoutsAcross(['r1', 'r2', 'r3']);
      expect(globalKeycloakBreaker().state).toBe('closed');
    });

    it('2 timeouts on each of 3 realms open it: every project realm fails fast, master does not', async () => {
      await timeoutsAcross(['r1', 'r1', 'r2', 'r2', 'r3', 'r3']);
      expect(globalKeycloakBreaker().state).toBe('open');
      // None of the realms reached its own threshold.
      expect(keycloakBreaker('auth', 'r1').state).toBe('closed');

      const fresh = jest.fn(async () => 'x');
      const err = await guardedKeycloakCall('admin', fresh, { realm: 'r9' }).catch((e) => e);
      expect(err.reason).toBe('circuit_open');
      expect(err.target).toBe('keycloak-global');
      expect(fresh).not.toHaveBeenCalled();
      await expect(guardedKeycloakCall('auth', async () => 'm', { realm: 'master' })).resolves.toBe('m');
    });

    it('timeouts on 2 realms do not open it', async () => {
      await timeoutsAcross(['r1', 'r2', 'r1', 'r2']);
      expect(globalKeycloakBreaker().state).toBe('closed');
    });

    it('3 realms whose own circuits opened open it', async () => {
      process.env.KEYCLOAK_BREAKER_FAILURES = '1';
      await timeoutsAcross(['r1', 'r2']);
      expect(globalKeycloakBreaker().state).toBe('closed');
      await timeoutsAcross(['r3']);
      expect(keycloakBreaker('auth', 'r3').state).toBe('open');
      expect(globalKeycloakBreaker().state).toBe('open');
    });

    it('connection failures open it whatever the realm count', async () => {
      for (let i = 0; i < 5; i++) await guardedKeycloakCall('auth', refused, { realm: 'only-one' }).catch(() => undefined);
      expect(globalKeycloakBreaker().state).toBe('open');
    });

    it('half-open after the cool-down; a successful probe closes it', async () => {
      await timeoutsAcross(['r1', 'r1', 'r2', 'r2', 'r3', 'r3']);
      expect(globalKeycloakBreaker().state).toBe('open');
      await jest.advanceTimersByTimeAsync(15_000);
      await expect(guardedKeycloakCall('auth', async () => 'ok', { realm: 'r4' })).resolves.toBe('ok');
      expect(globalKeycloakBreaker().state).toBe('closed');
    });
  });

  describe('bounded registry', () => {
    it('keeps at most KEYCLOAK_BREAKER_MAX_REALMS breakers, evicting idle ones', async () => {
      process.env.KEYCLOAK_BREAKER_MAX_REALMS = '10';
      for (let i = 0; i < 500; i++) {
        await guardedKeycloakCall('auth', async () => 'ok', { realm: `hostile-${i}` });
      }
      expect(keycloakBreakerCount()).toBeLessThanOrEqual(10);
    });

    it('never evicts a breaker with a call in flight, nor master', async () => {
      process.env.KEYCLOAK_BREAKER_MAX_REALMS = '10';
      await guardedKeycloakCall('auth', async () => 'm', { realm: 'master' });
      const held = guardedKeycloakCall('auth', never, { realm: 'busy' }).catch((e) => e);
      const busy = keycloakBreaker('auth', 'busy');
      for (let i = 0; i < 100; i++) await guardedKeycloakCall('auth', async () => 'ok', { realm: `r-${i}` });
      expect(keycloakBreaker('auth', 'busy')).toBe(busy);
      expect(busy.inFlight).toBe(1);
      await jest.advanceTimersByTimeAsync(8_000);
      await held;
    });
  });

  describe('answers that are not answers', () => {
    it('a 502/503/504 from Keycloak becomes a 503 KeycloakUnavailableError for the caller', async () => {
      for (const status of [502, 503, 504]) {
        const err = await guardedKeycloakCall(
          'auth',
          async () => {
            throw Object.assign(new Error('x'), { response: { status, data: { secret: 'token' } } });
          },
          { realm: `r${status}` },
        ).catch((e) => e);
        expect(err).toBeInstanceOf(KeycloakUnavailableError);
        expect(err.reason).toBe('bad_gateway');
        expect(JSON.stringify(err.getResponse())).not.toContain('token');
      }
    });

    it('rethrowIfKeycloakDown turns a plain 500 into a 503 and leaves 4xx alone', () => {
      const e500 = Object.assign(new Error('x'), { response: { status: 500 } });
      const e401 = Object.assign(new Error('x'), { response: { status: 401 } });
      expect(() => rethrowIfKeycloakDown(e500)).toThrow(KeycloakUnavailableError);
      expect(() => rethrowIfKeycloakDown(e401)).not.toThrow();
    });

    it('a caller that aborts its own request does not count as a breaker failure', async () => {
      for (let i = 0; i < 10; i++) {
        const ctl = new AbortController();
        const p = guardedKeycloakCall(
          'auth',
          (signal) =>
            new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' })))),
          { realm: 'aborts', callerSignal: ctl.signal },
        ).catch((e) => e);
        ctl.abort();
        const err = await p;
        expect(isKeycloakUnavailable(err)).toBe(false);
      }
      expect(keycloakBreaker('auth', 'aborts').state).toBe('closed');
      expect(keycloakBreaker('auth', 'aborts').idle).toBe(true);
    });
  });

  describe('per-operation timeout and request deadline', () => {
    it('withLongKeycloakTimeout gives 60 s instead of 10 s', async () => {
      let done = false;
      const p = withLongKeycloakTimeout(() => guardedKeycloakCall('admin', never, { realm: 'r' })).catch((e) => e);
      void p.then(() => (done = true));
      await jest.advanceTimersByTimeAsync(10_000);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(50_000);
      expect((await p).reason).toBe('timeout');
    });

    it('ignoreOpenCircuit lets a rollback through an open circuit (still timed)', async () => {
      for (let i = 0; i < 5; i++) {
        await guardedKeycloakCall('admin', refused, { realm: 'gone' }).catch(() => undefined);
      }
      expect(keycloakBreaker('admin', 'gone').state).toBe('open');
      expect(globalKeycloakBreaker().state).toBe('open');
      const del = jest.fn(async () => 'deleted');
      await expect(
        withLongKeycloakTimeout(() => guardedKeycloakCall('admin', del, { realm: 'gone' }), { ignoreOpenCircuit: true }),
      ).resolves.toBe('deleted');
      expect(del).toHaveBeenCalledTimes(1);
    });

    it('ignoreOpenCircuit covers the first call only: later calls in the scope and calls started inside it are refused', async () => {
      for (let i = 0; i < 5; i++) {
        await guardedKeycloakCall('admin', refused, { realm: 'gone' }).catch(() => undefined);
      }
      const nested = jest.fn(async () => 'nested');
      const later = jest.fn(async () => 'later');
      const del = jest.fn(async () => guardedKeycloakCall('admin', nested, { realm: 'gone' }).catch((e) => e));
      const { inner, second } = await withLongKeycloakTimeout(
        async () => {
          const inner = await guardedKeycloakCall('admin', del, { realm: 'gone' });
          const second = await guardedKeycloakCall('admin', later, { realm: 'gone' }).catch((e) => e);
          return { inner, second };
        },
        { ignoreOpenCircuit: true },
      );
      expect(del).toHaveBeenCalledTimes(1);
      expect(inner.reason).toBe('circuit_open');
      expect(nested).not.toHaveBeenCalled();
      expect(second.reason).toBe('circuit_open');
      expect(later).not.toHaveBeenCalled();
      // Nor after the scope.
      expect((await guardedKeycloakCall('admin', later, { realm: 'gone' }).catch((e) => e)).reason).toBe('circuit_open');
    });

    it('a deadline that has passed refuses to start a call', async () => {
      const fn = jest.fn(async () => 'x');
      const p = withKeycloakDeadline(async () => {
        await new Promise((r) => setTimeout(r, 1_000));
        return guardedKeycloakCall('auth', fn, { realm: 'r' });
      }, 500).catch((e) => e);
      await jest.advanceTimersByTimeAsync(1_000);
      expect((await p).reason).toBe('timeout');
      expect(fn).not.toHaveBeenCalled();
    });

    it('a deadline bounds a chain of calls in total and refuses to start one past it', async () => {
      const started: number[] = [];
      const chain = withKeycloakDeadline(async () => {
        for (let i = 0; i < 5; i++) {
          await guardedKeycloakCall(
            'admin',
            () => {
              started.push(Date.now());
              return new Promise((r) => setTimeout(() => r('slow'), 4_000));
            },
            { realm: 'r' },
          );
        }
      }, 12_000).catch((e) => e);
      await jest.advanceTimersByTimeAsync(12_000);
      const err = await chain;
      expect(err.reason).toBe('timeout');
      expect(started).toHaveLength(3);
    });

    it('lookups cut by the optional-lookup limit are not breaker failures (master answering in 1.2 s, limit 300 ms)', async () => {
      process.env.KEYCLOAK_TIMEOUT_OPTIONAL_MS = '300';
      const slow = () => new Promise<boolean>((r) => setTimeout(() => r(true), 1_200));
      for (let i = 0; i < 5; i++) {
        const p = optionalKeycloakLookup('admin', 'master', () => guardedKeycloakCall('admin', slow, { realm: 'master' }), false);
        await jest.advanceTimersByTimeAsync(300);
        await expect(p).resolves.toBe(false);
      }
      expect(keycloakBreaker('admin', 'master').state).toBe('closed');
      expect(keycloakBreaker('admin', 'master').idle).toBe(true);
      // Nor do they feed the global rule from project realms.
      for (const realm of ['p1', 'p1', 'p2', 'p2', 'p3', 'p3']) {
        const p = optionalKeycloakLookup('admin', realm, () => guardedKeycloakCall('admin', slow, { realm }), false);
        await jest.advanceTimersByTimeAsync(300);
        await p;
      }
      expect(globalKeycloakBreaker().state).toBe('closed');
      await jest.advanceTimersByTimeAsync(1_200);
    });

    it('sign-in calls cut by the request deadline are not breaker failures (master answering in 0.4 s)', async () => {
      for (let i = 0; i < 5; i++) {
        const p = withKeycloakDeadline(
          () => guardedKeycloakCall('auth', () => new Promise((r) => setTimeout(() => r('t'), 400)), { realm: 'master' }),
          300,
        ).catch((e: any) => e);
        await jest.advanceTimersByTimeAsync(300);
        expect(((await p) as any).reason).toBe('timeout');
      }
      expect(keycloakBreaker('auth', 'master').state).toBe('closed');
      expect(keycloakBreaker('auth', 'master').idle).toBe(true);
      await jest.advanceTimersByTimeAsync(400);
    });

    it('optionalKeycloakLookup is skipped at once while the circuit is not closed', async () => {
      await timeouts('r1', 5);
      const lookup = jest.fn(async () => true);
      await expect(optionalKeycloakLookup('auth', 'r1', lookup, false)).resolves.toBe(false);
      expect(lookup).not.toHaveBeenCalled();
      await expect(optionalKeycloakLookup('auth', 'r2', lookup, false)).resolves.toBe(true);
    });
  });

  describe('URLs', () => {
    it('reads the realm from /realms/{r} and /admin/realms/{r}; other paths on the same origin are untouched', () => {
      registerKeycloakBaseUrl('http://kc:8080');
      registerKeycloakBaseUrl('http://host/auth');
      expect(keycloakCallFor('http://kc:8080/realms/p%201/protocol/openid-connect/token')).toEqual({ cls: 'auth', realm: 'p 1' });
      expect(keycloakCallFor('http://kc:8080/admin/realms/p1/users')).toEqual({ cls: 'admin', realm: 'p1' });
      expect(keycloakCallFor('http://kc:8080/admin/realms')).toEqual({ cls: 'admin', realm: '-' });
      expect(keycloakCallFor('http://kc:8080/health/ready')).toBeNull();
      expect(keycloakCallFor('http://host/auth/realms/x/protocol/openid-connect/certs')).toEqual({ cls: 'jwks', realm: 'x' });
      // Same origin, outside the base path: not Keycloak.
      expect(keycloakCallFor('http://host/other/realms/x')).toBeNull();
      expect(keycloakCallFor('http://host/authx/realms/x')).toBeNull();
      // A prefix as long as the base path must not be read as the base path.
      expect(keycloakCallFor('http://host/xyzw/realms/x/protocol/openid-connect/token')).toBeNull();
      expect(keycloakCallFor('http://host/xyzw/admin/realms/x/users')).toBeNull();
    });
  });

  describe('admin client adapter', () => {
    /**
     * Shaped like @keycloak/keycloak-admin-client 24: private fields on the client, resources that
     * hold the client in a private field, methods made as own arrow properties that read the
     * client's request options per request, and a `realmName` the calls default to.
     */
    class FakeAgent {
      #client: FakeClient;
      constructor(client: FakeClient) {
        this.#client = client;
      }
      find = async (payload: { realm?: string } = {}) => {
        const options = { ...this.#client.getRequestOptions() };
        this.#client.seen.push({ realm: payload.realm ?? this.#client.realmName, signal: options.signal as AbortSignal });
        return this.#client.respond();
      };
    }
    class FakeClient {
      #requestOptions: RequestInit;
      #token = 'not-logged';
      realmName = 'master';
      seen: Array<{ realm: string; signal: AbortSignal }> = [];
      respond: () => Promise<unknown> = async () => [];
      users: FakeAgent;
      constructor(opts: { requestOptions: RequestInit }) {
        this.#requestOptions = opts.requestOptions;
        this.users = new FakeAgent(this);
      }
      getRequestOptions() {
        return this.#requestOptions;
      }
      async auth() {
        this.#token = 'ok';
      }
      token() {
        return this.#token;
      }
    }

    it('works with private fields, keys calls by realm, and hands each request the call signal', async () => {
      const raw = new FakeClient({ requestOptions: keycloakAdminRequestOptions() });
      const client = guardKeycloakAdminClient(raw);

      await client.auth();
      expect(client.token()).toBe('ok');
      await expect(client.users.find({ realm: 'p1' })).resolves.toEqual([]);
      await expect(client.users.find()).resolves.toEqual([]);
      expect(raw.seen.map((s) => s.realm)).toEqual(['p1', 'master']);
      expect(raw.seen[0].signal).toBeInstanceOf(AbortSignal);

      raw.respond = never;
      const pending = [1, 2, 3, 4, 5].map(() => client.users.find({ realm: 'slow' }).catch((e: unknown) => e));
      await jest.advanceTimersByTimeAsync(10_000);
      const errs = (await Promise.all(pending)) as KeycloakUnavailableError[];
      expect(errs.every((e) => e.reason === 'timeout' && e.realm === 'slow')).toBe(true);
      expect(raw.seen[2].signal.aborted).toBe(true);
      expect(keycloakBreaker('admin', 'slow').state).toBe('open');
      expect(keycloakBreaker('admin', 'master').state).toBe('closed');
    });
  });
});
