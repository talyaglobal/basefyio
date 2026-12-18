/**
 * The unauthenticated CLI login start stores only a well-formed state:
 * a loopback port and the CLI's fixed-size hex nonce (SEC-1218-9).
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { randomBytes } from 'crypto';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { RATE_LIMIT_KEY, RateLimitGuard } from '../../common/guards/rate-limit.guard';

function build() {
  const redis = { set: jest.fn(async () => undefined) };
  const svc = Object.create(AuthService.prototype) as any;
  svc.redis = redis;
  svc.config = { get: (k: string) => (k === 'appUrl' ? 'https://app.example' : undefined) };
  svc.CLI_LOGIN_STATE_PREFIX = 'platform_cli_login_state';
  svc.CLI_LOGIN_STATE_TTL = 300;
  return { svc: svc as AuthService, redis };
}

describe('startCliLogin input bounds', () => {
  const nonce = randomBytes(32).toString('hex');

  it('accepts what the CLI sends', async () => {
    const { svc, redis } = build();
    await expect(svc.startCliLogin(53682, nonce)).resolves.toMatch(/^https:\/\/app\.example\/cli-authorize\?cli_state=[a-f0-9]{32}$/);
    expect(redis.set).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['too long', 'a'.repeat(100_000)],
    ['not hex', 'z'.repeat(64)],
    ['short', 'ab'],
    ['not a string', { a: 1 } as any],
  ])('refuses a nonce that is %s and stores nothing', async (_why, bad) => {
    const { svc, redis } = build();
    await expect(svc.startCliLogin(53682, bad)).rejects.toThrow(BadRequestException);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('refuses a port outside the loopback user range or not an integer', async () => {
    const { svc } = build();
    await expect(svc.startCliLogin(80, nonce)).rejects.toThrow(BadRequestException);
    await expect(svc.startCliLogin(70000, nonce)).rejects.toThrow(BadRequestException);
    await expect(svc.startCliLogin(1024.5, nonce)).rejects.toThrow(BadRequestException);
  });

  it('both start routes are rate limited per address', () => {
    for (const name of ['cliLoginState', 'cliLogin'] as const) {
      const handler = (AuthController.prototype as any)[name];
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({ maxRequests: 20, windowSeconds: 60 });
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(RateLimitGuard);
    }
  });
});
