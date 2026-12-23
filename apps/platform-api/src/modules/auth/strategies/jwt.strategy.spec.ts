import { JwtStrategy, fallbackEmailOf, queryAccessToken } from './jwt.strategy';

describe('queryAccessToken: ?access_token= only on GET event streams (#15)', () => {
  const req = (method: string, path: string, token: unknown = 'jwt') => ({
    method,
    path,
    originalUrl: `/api${path}?access_token=${String(token)}`,
    query: { access_token: token },
  });

  it('accepts it on GET for the realtime stream and job event streams', () => {
    expect(queryAccessToken(req('GET', '/realtime/stream'))).toBe('jwt');
    expect(queryAccessToken(req('GET', '/projects/p1/export/jobs/j1/events'))).toBe('jwt');
    expect(queryAccessToken(req('GET', '/projects/import-supabase/jobs/j1/events/'))).toBe('jwt');
  });

  it('refuses it on any other path', () => {
    expect(queryAccessToken(req('GET', '/projects'))).toBeNull();
    expect(queryAccessToken(req('GET', '/auth/profile'))).toBeNull();
    expect(queryAccessToken(req('GET', '/projects/stream-settings'))).toBeNull();
    expect(queryAccessToken(req('GET', '/projects/p1/events/list'))).toBeNull();
  });

  it('refuses it for any method but GET, even on a stream path', () => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(queryAccessToken(req(m, '/realtime/stream'))).toBeNull();
    }
  });

  it('ignores a missing, empty or non-string value', () => {
    expect(queryAccessToken({ method: 'GET', path: '/realtime/stream', query: {} })).toBeNull();
    expect(queryAccessToken(req('GET', '/realtime/stream', ''))).toBeNull();
    expect(queryAccessToken(req('GET', '/realtime/stream', ['a', 'b']))).toBeNull();
    expect(queryAccessToken(undefined)).toBeNull();
  });

  it('falls back to originalUrl when the request has no path', () => {
    expect(queryAccessToken({ method: 'GET', originalUrl: '/api/realtime/stream?access_token=x', query: { access_token: 'x' } })).toBe('x');
  });
});

describe('matching an unknown sub to an account by address (SEC-1218-26)', () => {
  function strategy(mode?: string) {
    const users: Record<string, { id: string }> = { 'victim@x.com': { id: 'victim-id' } };
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: any) => (where.id ? null : users[where.email] ?? null)),
      },
    };
    const s = Object.create(JwtStrategy.prototype) as any;
    s.prisma = prisma;
    s.emailFallbackMode = mode;
    return s as JwtStrategy;
  }

  it('matches only a verified email claim', async () => {
    await expect(strategy().validate({ sub: 'kc-new', email: 'Victim@x.com', email_verified: true })).resolves.toMatchObject({ sub: 'victim-id' });
    await expect(strategy().validate({ sub: 'kc-new', email: 'victim@x.com', email_verified: false })).resolves.toMatchObject({ sub: 'kc-new' });
    await expect(strategy().validate({ sub: 'kc-new', email: 'victim@x.com' })).resolves.toMatchObject({ sub: 'kc-new' });
  });

  it('never matches by an address-shaped username', async () => {
    await expect(strategy().validate({ sub: 'kc-new', preferred_username: 'victim@x.com', email_verified: true })).resolves.toMatchObject({ sub: 'kc-new' });
  });

  it('JWT_EMAIL_FALLBACK=any restores the former rule, off disables it', () => {
    expect(fallbackEmailOf({ email: 'a@b.c' }, 'any')).toBe('a@b.c');
    expect(fallbackEmailOf({ preferred_username: 'a@b.c' }, 'any')).toBe('a@b.c');
    expect(fallbackEmailOf({ email: 'a@b.c', email_verified: true }, 'off')).toBe('');
    expect(fallbackEmailOf({ email: 'a@b.c', email_verified: 'true' }, undefined)).toBe('a@b.c');
  });
});

describe('the session id of the token (SEC-61)', () => {
  function strategy() {
    const s = Object.create(JwtStrategy.prototype) as any;
    s.prisma = { user: { findUnique: jest.fn(async () => null) } };
    return s as JwtStrategy;
  }

  it('takes sid, falls back to session_state, and is absent otherwise', async () => {
    await expect(strategy().validate({ sub: 'u1', sid: 's1', session_state: 's0' })).resolves.toMatchObject({ sid: 's1' });
    await expect(strategy().validate({ sub: 'u1', session_state: 's2' })).resolves.toMatchObject({ sid: 's2' });
    expect((await strategy().validate({ sub: 'u1' })).sid).toBeUndefined();
  });
});
