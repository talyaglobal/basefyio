jest.mock('../../modules/redis/redis.service', () => ({ RedisService: class {} }));

import {
  DEFAULT_PROJECT_RATE_RULES,
  ProjectRateLimitGuard,
  classifyProjectRequest,
  projectRateLimitEnabled,
  projectRateRules,
  rateLimitKey,
} from './project-rate-limit.guard';
import { PublicApiController } from '../../modules/projects/public-api.controller';
import { PublicCollectionApiController } from '../../modules/projects/public-collection-api.controller';
import { ProjectSdkAuthController } from '../../modules/projects/project-sdk-auth.controller';
import { SupabaseAuthCompatController } from '../../modules/projects/supabase-auth-compat.controller';

describe('project rate limit settings (#321, #350)', () => {
  it('is off unless PROJECT_RATE_LIMIT is on', () => {
    expect(projectRateLimitEnabled({})).toBe(false);
    expect(projectRateLimitEnabled({ PROJECT_RATE_LIMIT: 'off' })).toBe(false);
    expect(projectRateLimitEnabled({ PROJECT_RATE_LIMIT: 'on' })).toBe(true);
  });

  it('reads per-class overrides as requests/seconds and ignores bad values', () => {
    const rules = projectRateRules({ PROJECT_RATE_LIMIT_SIGNUP: '5/60', PROJECT_RATE_LIMIT_REST: 'lots' });
    expect(rules.signup).toEqual({ limit: 5, windowSeconds: 60 });
    expect(rules.rest).toEqual(DEFAULT_PROJECT_RATE_RULES.rest);
  });

  it('classifies sign-ups, credential checks, other auth and data requests', () => {
    expect(classifyProjectRequest('POST', '/api/rest/v1/auth/signup')).toBe('signup');
    expect(classifyProjectRequest('POST', '/api/auth/v1/signup?redirect_to=x')).toBe('signup');
    expect(classifyProjectRequest('POST', '/api/rest/v1/auth/signin')).toBe('credential');
    expect(classifyProjectRequest('POST', '/api/auth/v1/token?grant_type=password')).toBe('credential');
    expect(classifyProjectRequest('POST', '/api/rest/v1/auth/forgot-password')).toBe('credential');
    expect(classifyProjectRequest('GET', '/api/rest/v1/auth/me')).toBe('auth');
    expect(classifyProjectRequest('GET', '/api/rest/v1/pub?select=*')).toBe('rest');
    expect(classifyProjectRequest('GET', '/api/rest/v1/collections/orders')).toBe('rest');
    // A table that happens to be called "signup" is data, not auth.
    expect(classifyProjectRequest('POST', '/api/rest/v1/signup')).toBe('rest');
  });

  it('defaults keep normal browser and SDK traffic clear while cutting off scripts (#321, #350)', () => {
    const d = DEFAULT_PROJECT_RATE_RULES;
    // A dashboard page or SDK burst is well under 20 requests per second from one address.
    expect(d.rest.limit / d.rest.windowSeconds).toBeGreaterThanOrEqual(20);
    // Account creation and credential checks stay far tighter than data reads.
    expect(d.signup.limit).toBeLessThan(d.credential.limit);
    expect(d.credential.limit).toBeLessThan(d.auth.limit);
    expect(d.auth.limit).toBeLessThan(d.rest.limit);
    // Health probes and platform routes are not project edge routes: they are never classified here.
    expect(Reflect.getMetadata('__guards__', PublicApiController)).toContain(ProjectRateLimitGuard);
  });

  it('keys are per class, project, IP and window', () => {
    expect(rateLimitKey('signup', 'p1', '1.2.3.4', 60, 120_000)).toBe('prl:signup:p1:1.2.3.4:2');
  });

  it('is wired after the key guard on the REST and auth controllers', () => {
    for (const ctrl of [PublicApiController, PublicCollectionApiController, ProjectSdkAuthController, SupabaseAuthCompatController]) {
      const guards: unknown[] = Reflect.getMetadata('__guards__', ctrl) ?? [];
      expect(guards).toContain(ProjectRateLimitGuard);
      expect(guards.indexOf(ProjectRateLimitGuard)).toBeGreaterThan(0);
    }
  });
});

describe('ProjectRateLimitGuard', () => {
  const ORIGINAL = { ...process.env };
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  function ctx(req: Record<string, unknown>) {
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => (headers[k] = v) };
    return {
      headers,
      context: { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as any,
    };
  }

  function redisCounting() {
    const counts = new Map<string, number>();
    return {
      counts,
      getClient: () => ({
        eval: jest.fn(async (_script: string, _n: number, key: string) => {
          const n = (counts.get(key) ?? 0) + 1;
          counts.set(key, n);
          return n;
        }),
      }),
    };
  }

  const anonSignup = { method: 'POST', originalUrl: '/api/rest/v1/auth/signup', ip: '9.9.9.9', apiKeyPayload: { projectId: 'p1', role: 'anon' } };

  it('does nothing while the switch is off', async () => {
    delete process.env.PROJECT_RATE_LIMIT;
    const redis = redisCounting();
    const g = new ProjectRateLimitGuard(redis as any);
    for (let i = 0; i < 50; i++) await expect(g.canActivate(ctx(anonSignup).context)).resolves.toBe(true);
    expect(redis.counts.size).toBe(0);
  });

  it('answers 429 with Retry-After once one IP exceeds the sign-up budget, and sets RateLimit headers', async () => {
    process.env.PROJECT_RATE_LIMIT = 'on';
    process.env.PROJECT_RATE_LIMIT_SIGNUP = '3/60';
    const g = new ProjectRateLimitGuard(redisCounting() as any);
    for (let i = 0; i < 3; i++) {
      const c = ctx(anonSignup);
      await expect(g.canActivate(c.context)).resolves.toBe(true);
      expect(c.headers['RateLimit-Limit']).toBe('3');
      expect(c.headers['RateLimit-Remaining']).toBe(String(2 - i));
    }
    const refused = ctx(anonSignup);
    await expect(g.canActivate(refused.context)).rejects.toMatchObject({ status: 429 });
    expect(Number(refused.headers['Retry-After'])).toBeGreaterThan(0);
    // Another address has its own budget.
    await expect(g.canActivate(ctx({ ...anonSignup, ip: '8.8.8.8' }).context)).resolves.toBe(true);
  });

  it('never counts the auth health route, so a monitor cannot starve real sign-ins (#453)', async () => {
    process.env.PROJECT_RATE_LIMIT = 'on';
    process.env.PROJECT_RATE_LIMIT_AUTH = '2/60';
    const redis = redisCounting();
    const g = new ProjectRateLimitGuard(redis as any);
    const health = { method: 'GET', originalUrl: '/api/auth/v1/health', ip: '9.9.9.9', apiKeyPayload: { projectId: 'p1', role: 'anon' } };
    for (let i = 0; i < 10; i++) await expect(g.canActivate(ctx(health).context)).resolves.toBe(true);
    expect(redis.counts.size).toBe(0);
    // Other auth routes still count and are refused over the budget.
    const settings = { ...health, originalUrl: '/api/auth/v1/settings' };
    await g.canActivate(ctx(settings).context);
    await g.canActivate(ctx(settings).context);
    await expect(g.canActivate(ctx(settings).context)).rejects.toMatchObject({ status: 429 });
  });

  it('never counts the service key, and lets requests through when Redis fails', async () => {
    process.env.PROJECT_RATE_LIMIT = 'on';
    process.env.PROJECT_RATE_LIMIT_SIGNUP = '1/60';
    const redis = redisCounting();
    const g = new ProjectRateLimitGuard(redis as any);
    const service = { ...anonSignup, apiKeyPayload: { projectId: 'p1', role: 'service' } };
    for (let i = 0; i < 5; i++) await expect(g.canActivate(ctx(service).context)).resolves.toBe(true);
    expect(redis.counts.size).toBe(0);

    const broken = new ProjectRateLimitGuard({ getClient: () => ({ eval: jest.fn().mockRejectedValue(new Error('down')) }) } as any);
    await expect(broken.canActivate(ctx(anonSignup).context)).resolves.toBe(true);
  });
});
