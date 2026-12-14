import { Logger } from '@nestjs/common';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { GoTrueExceptionFilter } from '../../modules/projects/supabase-auth-compat.filter';
import { KeycloakAdminService } from '../../modules/auth/keycloak-admin.service';
import { KEYCLOAK_UNAVAILABLE_CODE, KeycloakUnavailableError } from './keycloak-resilience';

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
