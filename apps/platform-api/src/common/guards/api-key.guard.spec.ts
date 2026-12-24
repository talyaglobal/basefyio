import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { projectDeactivated, projectActivating } from '../project-hold';
import { ApiKeyGuard } from './api-key.guard';

function makeCtx(headers: Record<string, unknown>) {
  const req: any = { headers };
  const context: any = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => undefined,
    getClass: () => undefined,
  };
  return { context, req };
}

/** A Reflector that reports the given route scope, or none at all. */
const reflectorFor = (scope?: string) =>
  ({ getAllAndOverride: jest.fn().mockReturnValue(scope) }) as any;

// status is part of the row the guard reads: it wakes a sleeping project
// rather than refusing it, so a fixture without one is not a real project.
const PROJECT = {
  id: 'p1',
  anonKey: 'anon-key',
  serviceKey: 'svc-key',
  keycloakRealm: 'realm1',
  status: 'ACTIVE',
};
const prismaWith = (project: any) =>
  ({ project: { findFirst: jest.fn().mockResolvedValue(project) } }) as any;
const config = { get: jest.fn().mockReturnValue(undefined) } as any;

describe('ApiKeyGuard', () => {
  it('rejects a missing apikey header', async () => {
    const g = new ApiKeyGuard(prismaWith(null), config, reflectorFor());
    await expect(g.canActivate(makeCtx({}).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an unknown apikey', async () => {
    const g = new ApiKeyGuard(prismaWith(null), config, reflectorFor());
    await expect(
      g.canActivate(makeCtx({ apikey: 'nope' }).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts an anon key as anon / dbRole anon', async () => {
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor());
    const { context, req } = makeCtx({ apikey: 'anon-key' });
    await expect(g.canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload).toMatchObject({ projectId: 'p1', role: 'anon', dbRole: 'anon' });
  });

  it('accepts a service key as service / dbRole service_role', async () => {
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor());
    const { context, req } = makeCtx({ apikey: 'svc-key' });
    await g.canActivate(context);
    expect(req.apiKeyPayload).toMatchObject({ role: 'service', dbRole: 'service_role' });
  });

  it('treats a Bearer token that mirrors the apikey as anon (SDK default) without JWT verification', async () => {
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor());
    const verify = jest.spyOn(g as any, 'verifyProjectJwt');
    const { context, req } = makeCtx({ apikey: 'anon-key', authorization: 'Bearer anon-key' });
    await expect(g.canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload.dbRole).toBe('anon');
    expect(verify).not.toHaveBeenCalled();
  });

  it('rejects a forged Bearer JWT that fails verification', async () => {
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor());
    jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValue(null);
    const { context } = makeCtx({ apikey: 'anon-key', authorization: 'Bearer forged.jwt.token' });
    await expect(g.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('promotes to authenticated when the Bearer JWT verifies', async () => {
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor());
    jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValue({ sub: 'user-1' });
    const { context, req } = makeCtx({ apikey: 'anon-key', authorization: 'Bearer good.jwt.token' });
    await expect(g.canActivate(context)).resolves.toBe(true);
    expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    expect(req.apiKeyPayload.jwtClaims).toEqual({ sub: 'user-1', role: 'authenticated' });
  });

  describe('signed-out sessions (#445)', () => {
    const memory = () => {
      const m = new Map<string, string>();
      return {
        m,
        set: jest.fn(async (k: string, v: string) => void m.set(k, v)),
        mget: jest.fn(async (...keys: string[]) => keys.map((k) => m.get(k) ?? null)),
      };
    };
    const guardWith = (store: any) => {
      const redis = { durable: () => store } as any;
      const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor(), undefined, undefined, undefined, undefined, undefined, redis);
      return g;
    };

    it('refuses a token whose session was signed out, and admits another session', async () => {
      const store = memory();
      store.m.set('bf:revoked:sid:realm1:s-1', '1');
      const g = guardWith(store);
      jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValueOnce({ sub: 'user-1', sid: 's-1', iat: 1 });
      await expect(g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer a.b.c' }).context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValueOnce({ sub: 'user-1', sid: 's-2', iat: 1 });
      await expect(g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer a.b.c' }).context)).resolves.toBe(true);
    });

    it('after a global sign-out refuses older tokens of the user and admits newer ones', async () => {
      const store = memory();
      store.m.set('bf:revoked:sub:realm1:user-1', String(10_000));
      const g = guardWith(store);
      jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValueOnce({ sub: 'user-1', session_state: 's-9', iat: 9 });
      await expect(g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer a.b.c' }).context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValueOnce({ sub: 'user-1', sid: 's-10', iat: 11 });
      await expect(g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer a.b.c' }).context)).resolves.toBe(true);
    });

    it('admits the token when Redis cannot be read', async () => {
      const g = guardWith({ set: jest.fn(), mget: jest.fn().mockRejectedValue(new Error('down')) });
      jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValueOnce({ sub: 'user-1', sid: 's-1', iat: 1 });
      await expect(g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer a.b.c' }).context)).resolves.toBe(true);
    });
  });
});

/**
 * A key opens exactly one project.
 *
 * These cover the hole that let any project's public anon key act on every
 * other project: the guard resolved the key to its own project, but the
 * services acted on whichever project the request named, and only checked
 * access for dashboard users.
 */
describe('ApiKeyGuard — project binding', () => {
  const OWN = '11111111-1111-4111-8111-111111111111';
  const OTHER = '22222222-2222-4222-8222-222222222222';
  const ANON = 'anon-key-of-own-project';
  const SERVICE = 'service-key-of-own-project';

  const project = {
    id: OWN,
    anonKey: ANON,
    serviceKey: SERVICE,
    keycloakRealm: 'bf-own',
    status: 'ACTIVE',
  };

  function guardWith(binding?: string) {
    const prisma = {
      project: { findFirst: jest.fn().mockResolvedValue(project) },
    };
    const config = {
      get: jest.fn((key: string) =>
        key === 'SERVICE_KEY_PROJECT_BINDING' ? binding : undefined,
      ),
    };
    return new ApiKeyGuard(prisma as any, config as any, reflectorFor());
  }

  function context(request: Record<string, unknown>) {
    const req = {
      method: 'POST',
      originalUrl: '/api/test',
      headers: {},
      params: {},
      query: {},
      body: {},
      ...request,
    };
    return {
      req,
      ctx: {
        switchToHttp: () => ({ getRequest: () => req }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as any,
    };
  }

  describe('anon key', () => {
    it('is accepted on its own project', async () => {
      const { ctx, req } = context({ headers: { apikey: ANON }, params: { projectId: OWN } });
      await expect(guardWith().canActivate(ctx)).resolves.toBe(true);
      expect((req as any).apiKeyPayload.projectId).toBe(OWN);
    });

    it('is accepted where the route names no project at all', async () => {
      const { ctx } = context({ headers: { apikey: ANON } });
      await expect(guardWith().canActivate(ctx)).resolves.toBe(true);
    });

    it('is refused when the path names another project', async () => {
      const { ctx } = context({ headers: { apikey: ANON }, params: { projectId: OTHER } });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is refused when the body names another project (POST /sql/execute)', async () => {
      const { ctx } = context({
        headers: { apikey: ANON },
        body: { projectId: OTHER, query: 'select 1' },
      });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is refused when the query string names another project', async () => {
      const { ctx } = context({ headers: { apikey: ANON }, query: { projectId: OTHER } });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is refused when the path names its own project but the body names another', async () => {
      const { ctx } = context({
        headers: { apikey: ANON },
        params: { projectId: OWN },
        body: { projectId: OTHER },
      });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is refused from the query string too', async () => {
      const { ctx } = context({ query: { apikey: ANON, projectId: OTHER } });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is refused even when it also carries a Bearer mirror of itself', async () => {
      const { ctx } = context({
        headers: { apikey: ANON, authorization: `Bearer ${ANON}` },
        params: { projectId: OTHER },
      });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('service key', () => {
    it('is accepted on its own project', async () => {
      const { ctx } = context({ headers: { apikey: SERVICE }, params: { projectId: OWN } });
      await expect(guardWith().canActivate(ctx)).resolves.toBe(true);
    });

    it('is refused on another project by default', async () => {
      const { ctx } = context({ headers: { apikey: SERVICE }, params: { projectId: OTHER } });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('is allowed but logged on another project when binding is set back to log-only', async () => {
      const guard = guardWith('log');
      const warn = jest.spyOn((guard as any).logger, 'warn').mockImplementation(() => undefined);
      const { ctx } = context({ headers: { apikey: SERVICE }, params: { projectId: OTHER } });

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('CROSS-PROJECT SERVICE KEY'));
    });

    it('is still never accepted from the query string', async () => {
      const { ctx } = context({ query: { apikey: SERVICE } });
      await expect(guardWith().canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  it('rejects a key that belongs to no project', async () => {
    const prisma = { project: { findFirst: jest.fn().mockResolvedValue(null) } };
    const guard = new ApiKeyGuard(prisma as any, { get: jest.fn() } as any, reflectorFor());
    const { ctx } = context({ headers: { apikey: 'unknown' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

/**
 * Route scopes.
 *
 * The anon key ships inside every customer's browser bundle, so a route it can
 * reach is a route the whole internet can reach. These cover the second half of
 * that hole: the key was bound to its own project, but within that project it
 * still reached the user directory, the auth configuration and the identity
 * providers — list and delete users, reset passwords, repoint the IdP.
 */
describe('ApiKeyGuard — route scopes', () => {
  const PID = 'proj-1';
  const project = { id: PID, anonKey: 'anon', serviceKey: 'svc', keycloakRealm: 'r1', status: 'ACTIVE' };

  function guard(scope?: string, env: Record<string, string> = {}) {
    return new ApiKeyGuard(
      { project: { findFirst: jest.fn().mockResolvedValue(project) } } as any,
      { get: jest.fn((k: string) => env[k]) } as any,
      { getAllAndOverride: jest.fn().mockReturnValue(scope) } as any,
    );
  }

  function ctx(headers: Record<string, unknown>) {
    const req: any = {
      method: 'POST',
      originalUrl: '/api/projects/proj-1/auth/users',
      headers,
      params: { projectId: PID },
      query: {},
      body: {},
    };
    return {
      req,
      context: {
        switchToHttp: () => ({ getRequest: () => req }),
        getHandler: () => undefined,
        getClass: () => undefined,
      } as any,
    };
  }

  const verified = (g: ApiKeyGuard) =>
    jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValue({ sub: 'end-user-1' });

  describe("a route marked 'service'", () => {
    it('refuses the public anon key', async () => {
      const { context } = ctx({ apikey: 'anon' });
      await expect(guard('service').canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('refuses the anon key even with a signed-in end user behind it', async () => {
      const g = guard('service');
      verified(g);
      const { context } = ctx({ apikey: 'anon', authorization: 'Bearer real.jwt' });
      await expect(g.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('accepts the service key', async () => {
      const { context } = ctx({ apikey: 'svc' });
      await expect(guard('service').canActivate(context)).resolves.toBe(true);
    });

    it('says the key is public rather than that it is invalid', async () => {
      const { context } = ctx({ apikey: 'anon' });
      await expect(guard('service').canActivate(context)).rejects.toThrow(/service key/i);
    });
  });

  describe("a route marked 'authenticated'", () => {
    it('refuses a bare anon key', async () => {
      const { context } = ctx({ apikey: 'anon' });
      await expect(guard('authenticated').canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('accepts an anon key carrying a verified end-user JWT', async () => {
      const g = guard('authenticated');
      verified(g);
      const { context, req } = ctx({ apikey: 'anon', authorization: 'Bearer real.jwt' });
      await expect(g.canActivate(context)).resolves.toBe(true);
      expect(req.apiKeyPayload.dbRole).toBe('authenticated');
    });

    it('accepts the service key', async () => {
      const { context } = ctx({ apikey: 'svc' });
      await expect(guard('authenticated').canActivate(context)).resolves.toBe(true);
    });

    it('lets a deployment fall back to logging instead of refusing', async () => {
      const g = guard('authenticated', { ANON_WRITE_BINDING: 'log' });
      const warn = jest.spyOn((g as any).logger, 'warn').mockImplementation(() => undefined);
      const { context } = ctx({ apikey: 'anon' });
      await expect(g.canActivate(context)).resolves.toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('ANON WRITE'));
    });
  });

  describe('a route marked anon, or not marked at all', () => {
    it('accepts a bare anon key when explicitly public', async () => {
      const { context } = ctx({ apikey: 'anon' });
      await expect(guard('anon').canActivate(context)).resolves.toBe(true);
    });

    it('leaves an unmarked route exactly as it was', async () => {
      const { context } = ctx({ apikey: 'anon' });
      await expect(guard(undefined).canActivate(context)).resolves.toBe(true);
    });
  });

  /**
   * There are two ways out of key resolution — the normal path and the
   * shortcut for SDKs that mirror the key into the Authorization header. A
   * scope check on only one of them reads as covered and is not.
   */
  it('applies the scope on the mirrored-key shortcut too', async () => {
    const g = guard('service');
    const verify = jest.spyOn(g as any, 'verifyProjectJwt');
    const { context } = ctx({ apikey: 'anon', authorization: 'Bearer anon' });
    await expect(g.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(verify).not.toHaveBeenCalled();
  });

  it('publishes the payload before refusing, so the audit log can name the caller', async () => {
    const g = guard('service');
    const { context, req } = ctx({ apikey: 'anon' });
    await expect(g.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
    expect(req.apiKeyPayload).toMatchObject({ projectId: PID, role: 'anon' });
  });
});

describe('ApiKeyGuard — a sleeping project wakes on the first request', () => {
  const SLEEPING = {
    id: 'p1',
    anonKey: 'anon-key',
    serviceKey: 'service-key',
    keycloakRealm: 'kb-p1',
    status: 'PAUSED',
  };

  function guardFor(project: any) {
    const updates: any[] = [];
    const activity: any[] = [];
    const stamps: any[] = [];
    const prisma: any = {
      project: {
        findFirst: async () => project,
        updateMany: async (args: any) => {
          updates.push(args);
          // Only the first caller finds it still sleeping.
          const hit = project.status === 'PAUSED';
          if (hit) project.status = 'ACTIVE';
          return { count: hit ? 1 : 0 };
        },
      },
      projectUsage: {
        updateMany: async (args: any) => {
          stamps.push(args);
          return { count: 1 };
        },
      },
      projectActivityLog: {
        create: async (args: any) => {
          activity.push(args);
          return args;
        },
      },
    };
    const pooler = { calls: 0, regenerateConfig: async () => void pooler.calls++ };
    const realms = { enabled: [] as string[], enableRealm: async (r: string) => void realms.enabled.push(r) };
    const g = new ApiKeyGuard(prisma, config, reflectorFor(), pooler as any, realms as any);
    return { g, updates, activity, stamps, pooler, realms };
  }

  const ctx = () =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { apikey: 'anon-key' }, query: {}, params: {}, body: {} }),
      }),
      getHandler: () => undefined,
      getClass: () => undefined,
    }) as any;

  it('wakes it, admits the request, and refreshes the pooler', async () => {
    const h = guardFor({ ...SLEEPING });
    await expect(h.g.canActivate(ctx())).resolves.toBe(true);
    expect(h.updates[0].data).toMatchObject({ status: 'ACTIVE', pausedAt: null });
    expect(h.stamps).toHaveLength(1);
    expect(h.activity[0].data.title).toBe('Project activated by a request');
    // Fire and forget, so give the microtask queue a turn.
    await new Promise((r) => setImmediate(r));
    expect(h.pooler.calls).toBe(1);
    // Deactivation closed sign-in; activation opens it again.
    expect(h.realms.enabled).toEqual(['kb-p1']);
  });

  it('only one of a burst does the waking', async () => {
    const project = { ...SLEEPING };
    const h = guardFor(project);
    await Promise.all([h.g.canActivate(ctx()), h.g.canActivate(ctx()), h.g.canActivate(ctx())]);
    // Every request is admitted, but the activity line is written once.
    expect(h.activity).toHaveLength(1);
  });

  it('still refuses a legacy DEACTIVATED project rather than waking it', async () => {
    const h = guardFor({ ...SLEEPING, status: 'DEACTIVATED' });
    await expect(h.g.canActivate(ctx())).rejects.toThrow(/Invalid API key/);
    expect(h.updates).toEqual([]);
  });

  describe('and one a team member deactivated does too', () => {
    const HELD = { ...SLEEPING, deactivatedAt: new Date() };
    /** The guard around a wake service that answers `outcome`; what it does itself is in project-wake.service.spec.ts. */
    function held(outcome: 'open' | 'gone' | Error) {
      const wake = { ensureOpen: jest.fn(async () => { if (outcome instanceof Error) throw outcome; return outcome; }) };
      const g = new ApiKeyGuard(prismaWith(HELD), config, reflectorFor(), undefined, undefined, undefined, undefined, undefined, undefined, wake as any);
      const call = (over: Record<string, unknown> = {}) => {
        const { context, req } = makeCtx({ apikey: 'anon-key' });
        Object.assign(req, over);
        return { run: () => g.canActivate(context), req };
      };
      return { g, wake, call };
    }

    it('admits the request once the project is open', async () => {
      const { wake, call } = held('open');
      const { run, req } = call();
      await expect(run()).resolves.toBe(true);
      expect(wake.ensureOpen).toHaveBeenCalledWith(HELD, 'key');
      expect(req.apiKeyPayload).toMatchObject({ projectId: 'p1' });
      expect(req.projectStayedClosed).toBeUndefined();
    });

    it('answers why it stays closed, and marks the request so it is not billed', async () => {
      const { run, req } = held(projectDeactivated('plan_limit')).call();
      await expect(run()).rejects.toMatchObject({ status: 423 });
      expect(req.projectStayedClosed).toBe(true);
    });

    it('says when to come back while it is being opened', async () => {
      const setHeader = jest.fn();
      const { run } = held(projectActivating()).call({ res: { setHeader } });
      await expect(run()).rejects.toMatchObject({ status: 503 });
      expect(setHeader).toHaveBeenCalledWith('Retry-After', '5');
    });

    it('a project that is gone by now is an unknown key', async () => {
      await expect(held('gone').call().run()).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it.each([
      ['the service key in the URL', { headers: {}, query: { apikey: 'service-key' } }],
      ['a key used against another project', { params: { projectId: 'p2' } }],
      ['another project named in the header', { headers: { apikey: 'anon-key', 'x-project-id': 'p2' } }],
    ])('is not opened by %s', async (_, over) => {
      const { wake, call } = held('open');
      await expect(call(over).run()).rejects.toMatchObject({ status: expect.any(Number) });
      expect(wake.ensureOpen).not.toHaveBeenCalled();
    });

    it('is not opened by a key on the domain of another project', async () => {
      const wake = { ensureOpen: jest.fn() };
      const domains = { projectForHost: async () => 'p2' };
      const g = new ApiKeyGuard(prismaWith(HELD), config, reflectorFor(), undefined, undefined, undefined, domains as any, undefined, undefined, wake as any);
      await expect(g.canActivate(makeCtx({ apikey: 'anon-key', host: 'x.example.com' }).context)).rejects.toBeInstanceOf(ForbiddenException);
      expect(wake.ensureOpen).not.toHaveBeenCalled();
    });

    it('is open before the user token is checked: that needs its sign-in', async () => {
      const { g, wake, call } = held('open');
      const verify = jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValue({ sub: 'u' });
      await call({ headers: { apikey: 'anon-key', authorization: 'Bearer a.b.c' } }).run();
      expect(wake.ensureOpen.mock.invocationCallOrder[0]).toBeLessThan(verify.mock.invocationCallOrder[0]);
    });
  });

  it('the wake of a sleeping project never matches a deactivated one (#314)', async () => {
    const h = guardFor({ ...SLEEPING });
    await h.g.canActivate(ctx());
    expect(h.updates[0].where).toEqual({ id: 'p1', status: 'PAUSED', deactivatedAt: null });
  });

  it('leaves an awake project alone', async () => {
    const h = guardFor({ ...SLEEPING, status: 'ACTIVE' });
    await expect(h.g.canActivate(ctx())).resolves.toBe(true);
    expect(h.updates).toEqual([]);
    expect(h.activity).toEqual([]);
  });
});

describe('ApiKeyGuard counts monthly active users', () => {
  it('records the subject of a verified user token in the project realm', async () => {
    const mau = { record: jest.fn() };
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor(), undefined, undefined, mau as any);
    jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValue({ sub: 'user-1' });
    await g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer good.jwt.token' }).context);
    expect(mau.record).toHaveBeenCalledWith('realm1', 'user-1');
  });

  it('records nothing for a bare anon key, a mirrored key or a forged token', async () => {
    const mau = { record: jest.fn() };
    const g = new ApiKeyGuard(prismaWith(PROJECT), config, reflectorFor(), undefined, undefined, mau as any);
    await g.canActivate(makeCtx({ apikey: 'anon-key' }).context);
    await g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer anon-key' }).context);
    jest.spyOn(g as any, 'verifyProjectJwt').mockResolvedValue(null);
    await expect(
      g.canActivate(makeCtx({ apikey: 'anon-key', authorization: 'Bearer forged.jwt' }).context),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(mau.record).not.toHaveBeenCalled();
  });
});
