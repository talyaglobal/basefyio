import { Logger } from '@nestjs/common';
import {
  CircuitBreaker,
  KEYCLOAK_UNAVAILABLE_CODE,
  KeycloakUnavailableError,
  classifyKeycloakError,
  guardKeycloakAdminClient,
  guardedKeycloakCall,
  isKeycloakUnavailable,
  keycloakAdminRequestOptions,
  keycloakBreaker,
  keycloakCallClassFor,
  onKeycloakBreakerEvent,
  registerKeycloakBaseUrl,
  resetKeycloakResilienceForTests,
} from './keycloak-resilience';

const ENV_KEYS = [
  'KEYCLOAK_BREAKER_ENABLED',
  'KEYCLOAK_TIMEOUT_AUTH_MS',
  'KEYCLOAK_TIMEOUT_ADMIN_MS',
  'KEYCLOAK_TIMEOUT_JWKS_MS',
  'KEYCLOAK_BREAKER_FAILURES',
  'KEYCLOAK_BREAKER_WINDOW_MS',
  'KEYCLOAK_BREAKER_COOLDOWN_MS',
  'KEYCLOAK_BREAKER_MAX_INFLIGHT',
];

const never = () => new Promise<never>(() => undefined);
const answered = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

/** Settle every pending microtask so a rejected promise's handlers have run. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('keycloak-resilience', () => {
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

  /** One call that hangs until the auth timeout (8 s by default) fires. */
  async function timeOutOnce(cls: 'auth' | 'admin' | 'jwks' = 'auth', ms = 8_000) {
    const p = guardedKeycloakCall(cls, never);
    const settled = p.catch((e) => e);
    await jest.advanceTimersByTimeAsync(ms);
    return settled;
  }

  /** Five calls that hang at the same time, as they do when Keycloak stalls: the circuit opens. */
  async function openAuthCircuit() {
    const calls = Array.from({ length: 5 }, () => guardedKeycloakCall('auth', never).catch((e) => e));
    await jest.advanceTimersByTimeAsync(8_000);
    return Promise.all(calls);
  }

  describe('timeout', () => {
    it('rejects with a 503-shaped error at the class timeout and aborts the signal', async () => {
      let seen: AbortSignal | undefined;
      const p = guardedKeycloakCall('auth', (signal) => {
        seen = signal;
        return never();
      }).catch((e) => e);

      await jest.advanceTimersByTimeAsync(7_999);
      expect(seen!.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const err = await p;

      expect(err).toBeInstanceOf(KeycloakUnavailableError);
      expect(err.reason).toBe('timeout');
      expect(err.getStatus()).toBe(503);
      expect(err.getResponse()).toMatchObject({ code: KEYCLOAK_UNAVAILABLE_CODE, details: { retryAfterSeconds: 5 } });
      expect(seen!.aborted).toBe(true);
    });

    it('uses 10 s for admin calls and 5 s for JWKS, and reads overrides from the environment', async () => {
      const admin = guardedKeycloakCall('admin', never).catch((e) => e);
      const jwks = guardedKeycloakCall('jwks', never).catch((e) => e);
      let adminDone = false;
      let jwksDone = false;
      void admin.then(() => (adminDone = true));
      void jwks.then(() => (jwksDone = true));

      await jest.advanceTimersByTimeAsync(5_000);
      expect(jwksDone).toBe(true);
      expect(adminDone).toBe(false);
      await jest.advanceTimersByTimeAsync(5_000);
      expect(adminDone).toBe(true);

      process.env.KEYCLOAK_TIMEOUT_AUTH_MS = '250';
      const err = await timeOutOnce('auth', 250);
      expect(err.reason).toBe('timeout');
    });

    it('does not fire after a call that answered in time (no stray timer)', async () => {
      await expect(guardedKeycloakCall('auth', async () => 'ok')).resolves.toBe('ok');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('turns a refused connection into a 503 without the request attached', async () => {
      const refused = Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
        config: { data: 'password=secret' },
      });
      const err = await guardedKeycloakCall('auth', async () => {
        throw refused;
      }).catch((e) => e);
      expect(err).toBeInstanceOf(KeycloakUnavailableError);
      expect(err.reason).toBe('unreachable');
      expect(JSON.stringify(err.getResponse())).not.toContain('secret');
      expect((err as any).config).toBeUndefined();
    });

    it('passes a Keycloak answer (401, 400, 404, 500) through unchanged', async () => {
      for (const status of [400, 401, 404, 500]) {
        const original = answered(status);
        const err = await guardedKeycloakCall('auth', async () => {
          throw original;
        }).catch((e) => e);
        expect(err).toBe(original);
      }
    });
  });

  describe('breaker', () => {
    it('opens after 5 failures in the window, then fails at once without calling the target', async () => {
      const four = Array.from({ length: 4 }, () => guardedKeycloakCall('auth', never).catch((e) => e));
      await jest.advanceTimersByTimeAsync(8_000);
      await Promise.all(four);
      expect(keycloakBreaker('auth').state).toBe('closed');
      await timeOutOnce();
      expect(keycloakBreaker('auth').state).toBe('open');

      const target = jest.fn(never);
      const err = await guardedKeycloakCall('auth', target).catch((e) => e);
      expect(target).not.toHaveBeenCalled();
      expect(err.reason).toBe('circuit_open');
      expect(err.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(err.retryAfterSeconds).toBeLessThanOrEqual(15);
    });

    it('forgets failures older than the window', async () => {
      // Five failures, one every 8 s: never more than four inside the 30 s window.
      for (let i = 0; i < 5; i++) await timeOutOnce();
      expect(keycloakBreaker('auth').state).toBe('closed');
    });

    it('counts 502/503/504 and connection errors, not answers like 401 or 500', () => {
      expect(classifyKeycloakError(answered(401))).toBe('success');
      expect(classifyKeycloakError(answered(500))).toBe('success');
      expect(classifyKeycloakError(answered(502))).toBe('failure');
      expect(classifyKeycloakError(answered(503))).toBe('failure');
      expect(classifyKeycloakError(answered(504))).toBe('failure');
      expect(classifyKeycloakError({ code: 'ECONNRESET' })).toBe('failure');
      expect(classifyKeycloakError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))).toBe('failure');
      expect(classifyKeycloakError(new Error('something else'))).toBe('neutral');
    });

    it('a realm answering 500 over and over does not open the circuit', async () => {
      for (let i = 0; i < 20; i++) {
        await guardedKeycloakCall('auth', async () => {
          throw answered(500);
        }).catch(() => undefined);
      }
      expect(keycloakBreaker('auth').state).toBe('closed');
    });

    it('keeps the classes apart: an open auth circuit does not block admin calls', async () => {
      await openAuthCircuit();
      expect(keycloakBreaker('auth').state).toBe('open');
      await expect(guardedKeycloakCall('admin', async () => 'ok')).resolves.toBe('ok');
    });

    it('500 parallel calls while open all fail fast and none reaches the target', async () => {
      await openAuthCircuit();
      const target = jest.fn(never);
      const results = await Promise.all(
        Array.from({ length: 500 }, () => guardedKeycloakCall('auth', target).catch((e) => e)),
      );
      expect(target).not.toHaveBeenCalled();
      expect(results.every((e) => isKeycloakUnavailable(e) && e.reason === 'circuit_open')).toBe(true);
      expect(keycloakBreaker('auth').inFlight).toBe(0);
    });

    it('half-open after the cool-down: one probe goes through, the rest fail fast, success closes', async () => {
      await openAuthCircuit();
      await jest.advanceTimersByTimeAsync(15_000);

      let release!: (v: string) => void;
      const probeTarget = jest.fn(() => new Promise<string>((r) => (release = r)));
      const probe = guardedKeycloakCall('auth', probeTarget);
      expect(keycloakBreaker('auth').state).toBe('half-open');

      const other = jest.fn(async () => 'x');
      const err = await guardedKeycloakCall('auth', other).catch((e) => e);
      expect(other).not.toHaveBeenCalled();
      expect(err.reason).toBe('circuit_open');

      release('ok');
      await expect(probe).resolves.toBe('ok');
      expect(keycloakBreaker('auth').state).toBe('closed');
      await expect(guardedKeycloakCall('auth', async () => 'after')).resolves.toBe('after');
    });

    it('a failed probe opens the circuit again for another cool-down', async () => {
      await openAuthCircuit();
      await jest.advanceTimersByTimeAsync(15_000);
      const err = await timeOutOnce();
      expect(err.reason).toBe('timeout');
      expect(keycloakBreaker('auth').state).toBe('open');
      const target = jest.fn(never);
      expect((await guardedKeycloakCall('auth', target).catch((e) => e)).reason).toBe('circuit_open');
      expect(target).not.toHaveBeenCalled();
    });

    it('a probe that Keycloak answers with 401 closes the circuit (Keycloak is answering)', async () => {
      await openAuthCircuit();
      await jest.advanceTimersByTimeAsync(15_000);
      await guardedKeycloakCall('auth', async () => {
        throw answered(401);
      }).catch(() => undefined);
      expect(keycloakBreaker('auth').state).toBe('closed');
    });

    it('caps concurrent calls per class: the call past the cap fails fast', async () => {
      process.env.KEYCLOAK_BREAKER_MAX_INFLIGHT = '3';
      const target = jest.fn(never);
      const pending = [1, 2, 3].map(() => guardedKeycloakCall('auth', target).catch((e) => e));
      const fourth = await guardedKeycloakCall('auth', target).catch((e) => e);
      expect(fourth.reason).toBe('saturated');
      expect(target).toHaveBeenCalledTimes(3);
      expect(keycloakBreaker('auth').inFlight).toBe(3);
      await jest.advanceTimersByTimeAsync(8_000);
      await Promise.all(pending);
      expect(keycloakBreaker('auth').inFlight).toBe(0);
    });

    it('logs one line per state change with the target and counts, and emits events', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const log = jest.spyOn(Logger.prototype, 'log');
      const events: string[] = [];
      const stop = onKeycloakBreakerEvent((e) => {
        if (e.kind === 'state') events.push(`${e.target}:${e.from}->${e.to}`);
      });

      await openAuthCircuit();
      await jest.advanceTimersByTimeAsync(15_000);
      await guardedKeycloakCall('auth', async () => 'ok');
      stop();

      expect(events).toEqual([
        'keycloak-auth:closed->open',
        'keycloak-auth:open->half-open',
        'keycloak-auth:half-open->closed',
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/Keycloak circuit "keycloak-auth" realm "-" closed -> open \(failures in window: 5, in flight: 0\)/);
      expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
        expect.stringMatching(/"keycloak-auth" realm "-" open -> half-open/),
        expect.stringMatching(/"keycloak-auth" realm "-" half-open -> closed/),
      ]);
    });
  });

  describe('kill switch KEYCLOAK_BREAKER_ENABLED=false', () => {
    it('never opens and never caps, but the timeout still applies', async () => {
      process.env.KEYCLOAK_BREAKER_ENABLED = 'false';
      process.env.KEYCLOAK_BREAKER_MAX_INFLIGHT = '2';
      for (let i = 0; i < 10; i++) {
        const err = await timeOutOnce();
        expect(err.reason).toBe('timeout');
      }
      expect(keycloakBreaker('auth').state).toBe('closed');

      const target = jest.fn(async () => 'ok');
      await expect(Promise.all([1, 2, 3, 4].map(() => guardedKeycloakCall('auth', target)))).resolves.toEqual([
        'ok',
        'ok',
        'ok',
        'ok',
      ]);
      expect(target).toHaveBeenCalledTimes(4);
    });
  });

  describe('URL classes', () => {
    it('matches only registered Keycloak bases and classifies the path', () => {
      registerKeycloakBaseUrl('http://keycloak:8080/');
      registerKeycloakBaseUrl('not a url');
      registerKeycloakBaseUrl(undefined);
      expect(keycloakCallClassFor('http://keycloak:8080/realms/master/protocol/openid-connect/token')).toBe('auth');
      expect(keycloakCallClassFor('http://keycloak:8080/realms/p1/protocol/openid-connect/userinfo')).toBe('auth');
      expect(keycloakCallClassFor('http://keycloak:8080/realms/p1/protocol/openid-connect/certs')).toBe('jwks');
      expect(keycloakCallClassFor('http://keycloak:8080/realms/p1/.well-known/openid-configuration')).toBe('jwks');
      expect(keycloakCallClassFor('http://keycloak:8080/admin/realms/p1/users')).toBe('admin');
      expect(keycloakCallClassFor('http://keycloak:8081/realms/x')).toBeNull();
      expect(keycloakCallClassFor('http://keycloak:8080//admin/realms/p1')).toBe('admin');
      registerKeycloakBaseUrl('http://kc:80');
      expect(keycloakCallClassFor('http://kc/realms/p1/protocol/openid-connect/token')).toBe('auth');
      expect(keycloakCallClassFor('http://kc:80/admin/realms')).toBe('admin');
      expect(keycloakCallClassFor('https://ipwho.is/1.2.3.4')).toBeNull();
      expect(keycloakCallClassFor(undefined)).toBeNull();
    });
  });

  describe('admin client adapter', () => {
    it('runs resource methods and auth() through the admin breaker, with the call signal in the request options', async () => {
      const options = keycloakAdminRequestOptions();
      const seen: AbortSignal[] = [];
      const fake = {
        baseUrl: 'http://kc',
        users: {
          find: async () => {
            seen.push({ ...options }.signal as AbortSignal);
            return never();
          },
        },
        auth: async () => 'token',
        plain(this: any) {
          return this.baseUrl;
        },
      };
      const client = guardKeycloakAdminClient(fake);

      await expect(client.auth()).resolves.toBe('token');
      expect(client.plain()).toBe('http://kc');
      expect(client.baseUrl).toBe('http://kc');

      const p = client.users.find().catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(10_000);
      const err: any = await p;
      expect(err.reason).toBe('timeout');
      expect(err.target).toBe('keycloak-admin');
      expect(seen[0].aborted).toBe(true);
    });

    it('outside a guarded call the request options still carry a timeout signal', () => {
      const { signal } = { ...keycloakAdminRequestOptions() };
      expect(signal).toBeInstanceOf(AbortSignal);
    });
  });

  describe('CircuitBreaker (direct)', () => {
    it('reports Retry-After from the remaining cool-down', async () => {
      let now = 1_000_000;
      const b = new CircuitBreaker({
        cls: 'auth',
        realm: 'r',
        failures: 1,
        windowMs: 1_000,
        cooldownMs: 10_000,
        maxInFlight: 10,
        enabled: () => true,
        now: () => now,
      });
      b.acquire().failure();
      expect(b.state).toBe('open');
      now += 3_500;
      expect(b.retryAfterSeconds()).toBe(7);
      let thrown: any;
      try {
        b.acquire();
      } catch (e) {
        thrown = e;
      }
      expect(thrown.retryAfterSeconds).toBe(7);
      await flush();
    });

    it('a permit reported twice counts once', () => {
      const b = new CircuitBreaker({ cls: 'auth', realm: 'r', failures: 2, windowMs: 1_000, cooldownMs: 10_000, maxInFlight: 10, enabled: () => true });
      const p = b.acquire();
      p.failure();
      p.failure();
      expect(b.state).toBe('closed');
      expect(b.inFlight).toBe(0);
    });
  });
});
