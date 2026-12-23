import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTokens, getAccessToken, refreshSession, setTokens } from '@/lib/auth';

const tokens = (accessToken: string) => ({ accessToken, refreshToken: '', expiresIn: 300, tokenType: 'Bearer' }) as never;

describe('a refresh that is still under way at sign-out', () => {
  afterEach(() => vi.unstubAllGlobals());

  const setup = () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    vi.stubGlobal('window', { localStorage: store, location: { protocol: 'https:', hostname: 'app.test' } });
    vi.stubGlobal('localStorage', store);
    let answer!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { answer = r; })));
    setTokens(tokens('old'));
    return { answer: () => answer(Response.json({ accessToken: 'late', expiresIn: 300 })) };
  };

  it('keeps the new token when the session goes on', async () => {
    const { answer } = setup();
    const pending = refreshSession();
    answer();
    expect((await pending).ok).toBe(true);
    expect(getAccessToken()).toBe('late');
  });

  it('does not bring the ended session back', async () => {
    const { answer } = setup();
    const pending = refreshSession();
    clearTokens();
    answer();
    expect(await pending).toEqual({ ok: false, rejected: false, status: 0 });
    expect(getAccessToken()).toBeUndefined();
  });
});
