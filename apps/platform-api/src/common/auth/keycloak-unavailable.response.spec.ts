import { Logger } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { GoTrueExceptionFilter } from '../../modules/projects/supabase-auth-compat.filter';
import { KeycloakAdminService } from '../../modules/auth/keycloak-admin.service';
import {
  KEYCLOAK_UNAVAILABLE_CODE,
  KeycloakUnavailableError,
  guardKeycloakAdminClient,
  guardedKeycloakCall,
  keycloakBreaker,
  resetKeycloakResilienceForTests,
} from './keycloak-resilience';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { ApiKeyGuard } from '../guards/api-key.guard';
import * as jwt from 'jsonwebtoken';
import { UnauthorizedException } from '@nestjs/common';

function respond(filter: { catch(e: unknown, host: any): void }, exception: unknown) {
  const res: any = {
    statusCode: 0,
    body: undefined as any,
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  filter.catch(exception, { switchToHttp: () => ({ getResponse: () => res }) });
  return res;
}

describe('a Keycloak that is unavailable, as the client sees it', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('platform routes: 503 with a stable code and Retry-After', () => {
    const res = respond(new AllExceptionsFilter(), new KeycloakUnavailableError('keycloak-auth', 'circuit_open', 12));
    expect(res.statusCode).toBe(503);
    expect(res.headers['Retry-After']).toBe('12');
    expect(res.body).toMatchObject({ statusCode: 503, code: KEYCLOAK_UNAVAILABLE_CODE, details: { retryAfterSeconds: 12 } });
  });

  it('GoTrue routes: 503 with the same code and Retry-After', () => {
    const res = respond(new GoTrueExceptionFilter(), new KeycloakUnavailableError('keycloak-auth', 'timeout', 5));
    expect(res.statusCode).toBe(503);
    expect(res.headers['Retry-After']).toBe('5');
    expect(res.body).toMatchObject({ code: KEYCLOAK_UNAVAILABLE_CODE, error_code: KEYCLOAK_UNAVAILABLE_CODE });
  });

  it('the message names no host, URL or credential', () => {
    const err = new KeycloakUnavailableError('keycloak-admin', 'unreachable', 5);
    expect(JSON.stringify(err.getResponse())).not.toMatch(/https?:|keycloak:|password|token=/i);
  });
});

describe('KeycloakAdminService.withRetry and an unavailable Keycloak', () => {
  const svc = new KeycloakAdminService({ get: () => undefined } as any);
  const withRetry = (fn: () => Promise<unknown>) => (svc as any).withRetry('op', fn, 3, 1);

  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('does not retry a timeout or an open circuit (retrying only holds the caller longer)', async () => {
    for (const reason of ['timeout', 'circuit_open', 'saturated'] as const) {
      const fn = jest.fn(async () => {
        throw new KeycloakUnavailableError('keycloak-admin', reason, 5);
      });
      await expect(withRetry(fn)).rejects.toBeInstanceOf(KeycloakUnavailableError);
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  it('still retries a refused connection', async () => {
    const fn = jest.fn(async () => {
      throw new KeycloakUnavailableError('keycloak-admin', 'unreachable', 5);
    });
    await expect(withRetry(fn)).rejects.toBeInstanceOf(KeycloakUnavailableError);
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('token checks when the signing keys cannot be fetched', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('dashboard JWT: a key fetch that got no answer is a 503, any other failure stays a 401', () => {
    const guard = new JwtAuthGuard();
    const unavailable = new KeycloakUnavailableError('keycloak-jwks', 'timeout', 5, 'master');
    expect(() => guard.handleRequest(null, false, unavailable, {} as any)).toThrow(KeycloakUnavailableError);
    expect(() => guard.handleRequest(null, false, new Error('invalid signature'), {} as any)).toThrow(UnauthorizedException);
    expect(guard.handleRequest(null, { sub: 'u1' }, undefined, {} as any)).toEqual({ sub: 'u1' });
  });

  it('project JWT (API-key guard): no keys and no answer is a 503; a bad key answer stays null (401); never accepted', async () => {
    const token = jwt.sign({ sub: 'u1' }, 'x', { algorithm: 'HS256', keyid: 'k1' } as any).replace(/^[^.]+/, Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url'));
    const self = (getSigningKey: () => Promise<any>) => ({
      getJwksClient: () => ({ getSigningKey }),
      expectedIssuer: () => 'https://auth.example.test/realms/r',
      logger: new Logger('t'),
    });
    const verify = (getSigningKey: () => Promise<any>) =>
      (ApiKeyGuard.prototype as any).verifyProjectJwt.call(self(getSigningKey), token, 'r');

    await expect(
      verify(() => Promise.reject(new KeycloakUnavailableError('keycloak-jwks', 'circuit_open', 5, 'r'))),
    ).rejects.toBeInstanceOf(KeycloakUnavailableError);
    await expect(verify(() => Promise.reject(Object.assign(new Error('no key'), { name: 'SigningKeyNotFoundError' })))).resolves.toBeNull();
  });
});

describe('KeycloakAdminService decisions and start-up with an unavailable Keycloak', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function withClient(client: any) {
    const svc = new KeycloakAdminService({ get: () => undefined } as any);
    (svc as any).client = client;
    (svc as any).ensureAuth = async () => undefined;
    return svc;
  }

  it('realmExists: "no answer" is an error, not "the realm is missing"; a 404 is still false', async () => {
    const down = withClient({
      realms: { findOne: async () => Promise.reject(new KeycloakUnavailableError('keycloak-admin', 'timeout', 5, 'p1')) },
    });
    await expect(down.realmExists('p1')).rejects.toBeInstanceOf(KeycloakUnavailableError);
    const missing = withClient({
      realms: { findOne: async () => Promise.reject(Object.assign(new Error('nf'), { response: { status: 404 } })) },
    });
    await expect(missing.realmExists('p1')).resolves.toBe(false);
  });

  it.each([401, 403, 500, 502])('realmExists: a %i is an error, not "the realm is missing"', async (status) => {
    const svc = withClient({
      realms: { findOne: async () => Promise.reject(Object.assign(new Error('no'), { response: { status } })) },
    });
    await expect(svc.realmExists('p1')).rejects.toThrow('no');
  });

  it('createRealm never replaces an enabled realm that has users', async () => {
    const del = jest.fn();
    const create = jest.fn();
    const svc = withClient({
      realms: { findOne: async () => ({ realm: 'p1', enabled: true }), del, create },
      users: { count: async () => 3 },
    });
    await expect(svc.createRealm('p1')).rejects.toThrow('is in use and was not replaced');
    expect(del).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('getPlatformUserById: "no answer" is an error, not "no such user"', async () => {
    const down = withClient({
      users: { findOne: async () => Promise.reject(new KeycloakUnavailableError('keycloak-admin', 'circuit_open', 5, 'master')) },
    });
    await expect(down.getPlatformUserById('u1')).rejects.toBeInstanceOf(KeycloakUnavailableError);
  });

  it('deleteRealm passes an open circuit for the delete only: not for ensureAuth, not for calls started inside it', async () => {
    resetKeycloakResilienceForTests();
    try {
      for (let i = 0; i < 5; i++) keycloakBreaker('admin', 'p-gone').acquire().failure();
      expect(keycloakBreaker('admin', 'p-gone').state).toBe('open');
      const seen: string[] = [];
      const probe = (label: string) =>
        guardedKeycloakCall('admin', async () => 'answered', { realm: 'p-gone' }).then(
          (v) => seen.push(`${label}:${v}`),
          (e) => seen.push(`${label}:${e?.reason ?? e}`),
        );
      const del = jest.fn(async () => {
        await probe('inside');
      });
      const svc = withClient(guardKeycloakAdminClient({ realms: { del } }));
      (svc as any).ensureAuth = async () => {
        await probe('ensureAuth');
      };
      await expect(svc.deleteRealm('p-gone')).resolves.toBeUndefined();
      expect(del).toHaveBeenCalledTimes(1);
      expect(seen).toEqual(['ensureAuth:circuit_open', 'inside:circuit_open']);
    } finally {
      resetKeycloakResilienceForTests();
    }
  });

  it('start-up does not wait for Keycloak: onModuleInit returns at once and retries in the background', async () => {
    jest.useFakeTimers();
    const svc = new KeycloakAdminService({ get: () => undefined } as any);
    let attempts = 0;
    jest.spyOn(svc as any, 'authenticate').mockImplementation(() => {
      attempts++;
      return Promise.reject(new KeycloakUnavailableError('keycloak-admin', 'timeout', 5, 'master'));
    });
    const started = Date.now();
    await svc.onModuleInit();
    expect(Date.now() - started).toBeLessThan(50);
    expect(svc.isReady()).toBe(false);
    await jest.advanceTimersByTimeAsync(2_000 + 4_000);
    expect(attempts).toBe(3);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringMatching(/start-up failed \(attempt 1/));
    svc.onModuleDestroy();
  });
});
