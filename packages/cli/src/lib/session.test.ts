import { describe, expect, it, vi } from 'vitest';
import { revokeCliSession, sessionKind } from './session';

const jwt = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

const OFFLINE = jwt({ typ: 'Offline', sub: 'u1' });
const SHARED = jwt({ typ: 'Refresh', sub: 'u1' });

describe('sessionKind', () => {
  it('reads the refresh token type', () => {
    expect(sessionKind(OFFLINE)).toBe('offline');
    expect(sessionKind(SHARED)).toBe('shared');
  });

  it('is unknown for anything else', () => {
    expect(sessionKind(undefined)).toBe('unknown');
    expect(sessionKind('')).toBe('unknown');
    expect(sessionKind('opaque')).toBe('unknown');
    expect(sessionKind('a.!!!.c')).toBe('unknown');
    expect(sessionKind(jwt({ typ: 'Bearer' }))).toBe('unknown');
  });
});

describe('revokeCliSession', () => {
  it('ends an offline session on the server', async () => {
    const post = vi.fn(async () => ({}));
    expect(await revokeCliSession(OFFLINE, post)).toBe(true);
    expect(post).toHaveBeenCalledWith('/api/auth/logout', { refreshToken: OFFLINE });
  });

  it('never ends a shared dashboard session', async () => {
    const post = vi.fn(async () => ({}));
    expect(await revokeCliSession(SHARED, post)).toBe(false);
    expect(await revokeCliSession('opaque', post)).toBe(false);
    expect(await revokeCliSession(undefined, post)).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('does not throw when the server cannot be reached', async () => {
    const post = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(await revokeCliSession(OFFLINE, post)).toBe(false);
  });
});
