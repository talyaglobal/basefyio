/**
 * The API under a Keycloak stall, end to end in one process: a Nest HTTP server with the real
 * admission gate (ADMISSION_MODE=enforce, default limits), the real exception filter, the real SDK
 * auth service, and a fake Keycloak that accepts connections and never answers.
 *
 * 300 concurrent SDK refreshes go out at once, then REST requests that never touch Keycloak. The
 * REST requests must keep answering 200 at normal speed, the refreshes must end as clean 503s with
 * Retry-After, and the number of calls waiting on Keycloak must stay bounded.
 */
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../../modules/email/email.service', () => ({ EmailService: class {} }));
jest.mock('../../modules/redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('../../modules/auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../../modules/projects/project-auth-config.service', () => ({ ProjectAuthConfigService: class {} }));
jest.mock('../../modules/projects/project-mfa.service', () => ({ ProjectMfaService: class {} }));
jest.mock('../../modules/projects/imported-password.service', () => ({ ImportedPasswordService: class {} }));

import { Body, Controller, Get, INestApplication, Logger, Post, Req } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import axios from 'axios';
import * as http from 'http';
import { AddressInfo } from 'net';
import { AdmissionService } from '../../modules/admission/admission.service';
import { AdmissionInterceptor } from '../../modules/admission/admission.interceptor';
import { MetricsService } from '../../modules/health/metrics.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../modules/redis/redis.service';
import { ProjectSdkAuthService } from '../../modules/projects/project-sdk-auth.service';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { KEYCLOAK_UNAVAILABLE_CODE, keycloakBreaker, resetKeycloakResilienceForTests } from './keycloak-resilience';

const ENV: Record<string, string> = {
  ADMISSION_MODE: 'enforce',
  KEYCLOAK_TIMEOUT_AUTH_MS: '3000',
  KEYCLOAK_BREAKER_COOLDOWN_MS: '60000',
};

describe('API under a Keycloak stall (admission gate enforced)', () => {
  let app: INestApplication;
  let apiBase = '';
  let kcActive = 0;
  let kcMaxActive = 0;
  let kcReceived = 0;
  let keycloak: http.Server;
  let admission: AdmissionService;
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      if (process.env.E2E_KEEP_ENV && process.env[k] !== undefined && k !== 'ADMISSION_MODE') continue;
      process.env[k] = v;
    }
    resetKeycloakResilienceForTests();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    // Keycloak that takes every connection and never answers.
    keycloak = http.createServer((req, res) => {
      kcReceived++;
      kcActive++;
      kcMaxActive = Math.max(kcMaxActive, kcActive);
      res.on('close', () => kcActive--);
      req.resume();
    });
    await new Promise<void>((r) => keycloak.listen(0, '127.0.0.1', () => r()));
    const kcBase = `http://127.0.0.1:${(keycloak.address() as AddressInfo).port}`;

    const config = {
      get: (k: string) => ({ 'keycloak.url': kcBase, 'keycloak.publicUrl': 'https://auth.example.test' } as Record<string, string>)[k],
    };
    const sdk = new ProjectSdkAuthService(
      { project: { findFirst: async () => ({ id: 'p', name: 'P', keycloakRealm: 'realm-p', anonKey: 'x' }) } } as any,
      {} as any,
      {} as any,
      {} as any,
      new HttpService(axios.create({ timeout: 60_000 })),
      config as any,
      {} as any,
      {} as any,
      {} as any,
    );

    @Controller()
    class StallController {
      /** An SDK auth route: needs Keycloak. */
      @Post('rest/v1/auth/refresh')
      refresh(@Body() body: { refresh_token: string }, @Req() req: any) {
        return sdk.refresh(req.apiKeyPayload.projectId, body.refresh_token);
      }

      /** A REST route on project data: never touches Keycloak. */
      @Get('rest/v1/items')
      items() {
        return [{ id: 1 }];
      }
    }

    const moduleRef = await Test.createTestingModule({
      controllers: [StallController],
      providers: [
        AdmissionService,
        MetricsService,
        { provide: APP_INTERCEPTOR, useClass: AdmissionInterceptor },
        { provide: PrismaService, useValue: { project: { findUnique: async () => null } } },
        { provide: RedisService, useValue: { getClient: () => ({ eval: async () => { throw new Error('no redis'); } }) } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // What the API-key guard does: the request belongs to a project (the customer lane).
    app.use((req: any, _res: any, next: () => void) => {
      req.apiKeyPayload = { projectId: String(req.headers['x-project'] || 'p') };
      next();
    });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, '127.0.0.1');
    apiBase = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    admission = app.get(AdmissionService);
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    keycloak?.closeAllConnections();
    await new Promise<void>((r) => keycloak.close(() => r()));
    jest.restoreAllMocks();
    for (const k of Object.keys(ENV)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetKeycloakResilienceForTests();
  });

  /** One request over its own connection (no pooling limits in the way). */
  function call(method: 'GET' | 'POST', path: string, project: string) {
    const t0 = Date.now();
    return new Promise<{ status: number; ms: number; body: any; retryAfter?: string }>((resolve) => {
      const payload = method === 'POST' ? JSON.stringify({ refresh_token: 'r' }) : undefined;
      const req = http.request(
        `${apiBase}${path}`,
        {
          method,
          agent: false,
          headers: { 'x-project': project, ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let body: any = raw;
            try {
              body = JSON.parse(raw);
            } catch {
              /* text */
            }
            resolve({ status: res.statusCode ?? 0, ms: Date.now() - t0, body, retryAfter: res.headers['retry-after'] as string | undefined });
          });
        },
      );
      req.on('error', (err: any) => resolve({ status: 0, ms: Date.now() - t0, body: String(err?.code ?? err) }));
      if (payload) req.write(payload);
      req.end();
    });
  }

  it('300 concurrent auth requests: REST keeps answering, auth fails fast with 503, in flight stays bounded', async () => {
    // Opened in groups of 10, the next one once the server has accepted the last: the local listen
    // backlog (128 on macOS) would otherwise refuse part of them on a busy machine. All 300 are in
    // flight together either way (each one waits up to the 3 s timeout).
    let accepted = 0;
    const server = app.getHttpServer();
    const onConnection = () => accepted++;
    server.on('connection', onConnection);
    const auth: Array<ReturnType<typeof call>> = [];
    for (let i = 0; i < 300; i++) {
      for (let waited = 0; i % 10 === 0 && accepted < i && waited < 1_000; waited++) await new Promise((r) => setTimeout(r, 1));
      auth.push(call('POST', '/rest/v1/auth/refresh', `p-auth-${i}`));
    }
    server.off('connection', onConnection);

    // While the auth storm is in flight: sample the gate and send REST traffic.
    await new Promise((r) => setTimeout(r, 300));
    const gateDuringStorm = admission.gateStats().customer;
    const kcInFlightDuringStorm = kcActive;
    const rest = await Promise.all(Array.from({ length: 50 }, (_, i) => call('GET', '/rest/v1/items', `p-rest-${i}`)));
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        duringStorm: { gateCustomer: gateDuringStorm, keycloakInFlight: kcInFlightDuringStorm },
        restStatuses: [...new Set(rest.map((r) => r.status))],
        restMaxMs: Math.max(...rest.map((r) => r.ms)),
      }),
    );
    const authResults = await Promise.all(auth);

    const restStatuses = rest.map((r) => r.status);
    const restMax = Math.max(...rest.map((r) => r.ms));
    const authByStatus = authResults.reduce<Record<number, number>>((acc, r) => ((acc[r.status] = (acc[r.status] ?? 0) + 1), acc), {});
    const authMax = Math.max(...authResults.map((r) => r.ms));
    const fastFails = authResults.filter((r) => r.ms < 200).length;
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        breakerEnabled: (process.env.KEYCLOAK_BREAKER_ENABLED ?? 'true') !== 'false',
        authTimeoutMs: Number(process.env.KEYCLOAK_TIMEOUT_AUTH_MS),
        gateCustomerDuringStorm: gateDuringStorm,
        keycloakInFlightDuringStorm: kcInFlightDuringStorm,
        keycloakMaxInFlight: kcMaxActive,
        keycloakRequestsReceived: kcReceived,
        restStatuses: [...new Set(restStatuses)],
        restMaxMs: restMax,
        authByStatus,
        authFastFailsUnder200ms: fastFails,
        clientErrors: [...new Set(authResults.filter((r) => r.status === 0).map((r) => r.body))],
        authMaxMs: authMax,
        breakerState: keycloakBreaker('auth', 'realm-p').state,
      }),
    );

    expect(restStatuses.every((s) => s === 200)).toBe(true);
    expect(restMax).toBeLessThan(1_000);
    // The per-realm cap (48): one project's sign-ins cannot hold more than that.
    expect(kcMaxActive).toBeLessThanOrEqual(48);
    expect(gateDuringStorm.inflight).toBeLessThanOrEqual(48);
    expect(authByStatus[503]).toBe(300);
    const sample = authResults.find((r) => r.status === 503)!;
    expect(sample.body).toMatchObject({ statusCode: 503, code: KEYCLOAK_UNAVAILABLE_CODE });
    expect(Number(sample.retryAfter)).toBeGreaterThanOrEqual(1);
    expect(authMax).toBeLessThan(3_000 + 1_500);
    expect(keycloakBreaker('auth', 'realm-p').state).toBe('open');

    // After the storm, with the circuit open: an auth request answers in milliseconds.
    const after = await call('POST', '/rest/v1/auth/refresh', 'p-after');
    expect(after.status).toBe(503);
    expect(after.ms).toBeLessThan(200);
  }, 30_000);
});
