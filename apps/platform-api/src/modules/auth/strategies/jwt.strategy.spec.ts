import { queryAccessToken } from './jwt.strategy';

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
