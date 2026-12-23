import { describe, expect, it, vi } from 'vitest';
import { createRefresher, type SessionStore } from './refresh';

function memory(initial: { accessToken?: string; refreshToken?: string }) {
  let saved = { ...initial };
  const store: SessionStore = {
    read: () => ({ ...saved }),
    save: (t) => { saved = { accessToken: t.accessToken, refreshToken: t.refreshToken ?? saved.refreshToken }; },
    clear: () => { saved = {}; },
  };
  return { store, now: () => saved, set: (t: typeof initial) => { saved = t; } };
}
const refusal = (status?: number) =>
  Object.assign(new Error('request failed'), status ? { response: { status, data: { message: `answer ${status}` } } } : {});

describe('renewing the saved session', () => {
  const old = { accessToken: 'a1', refreshToken: 'r1' };

  it('saves both new tokens, and keeps the refresh token when the server sends none', async () => {
    const m = memory(old);
    expect(await createRefresher(m.store, async () => ({ accessToken: 'a2', refreshToken: 'r2' }))()).toEqual({ kind: 'ok', accessToken: 'a2' });
    expect(m.now()).toEqual({ accessToken: 'a2', refreshToken: 'r2' });
    await createRefresher(m.store, async () => ({ accessToken: 'a3' }))();
    expect(m.now()).toEqual({ accessToken: 'a3', refreshToken: 'r2' });
  });

  it('sends one request for calls made at the same time', async () => {
    const m = memory(old);
    const post = vi.fn(async () => ({ accessToken: 'a2', refreshToken: 'r2' }));
    const refresh = createRefresher(m.store, post);
    await Promise.all([refresh(), refresh(), refresh()]);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401])('ends the session on a %i', async (status) => {
    const m = memory(old);
    expect(await createRefresher(m.store, async () => { throw refusal(status); })()).toEqual({ kind: 'refused', status, message: `answer ${status}` });
    expect(m.now()).toEqual({});
  });

  it.each([undefined, 403, 408, 429, 500, 503])('keeps the login when the answer is %s', async (status) => {
    const m = memory(old);
    expect((await createRefresher(m.store, async () => { throw refusal(status); })()).kind).toBe('transient');
    expect(m.now()).toEqual(old);
  });

  it('uses the session another command renewed instead of deleting it', async () => {
    const m = memory(old);
    const other = { accessToken: 'b', refreshToken: 'rb' };
    const refresh = createRefresher(m.store, async () => { m.set(other); throw refusal(400); });
    expect(await refresh()).toEqual({ kind: 'ok', accessToken: 'b' });
    expect(m.now()).toEqual(other);
  });

  it('does not log in again after a logout in another terminal', async () => {
    const m = memory(old);
    const refresh = createRefresher(m.store, async () => { m.set({}); return { accessToken: 'late', refreshToken: 'late-r' }; });
    expect(await refresh()).toEqual({ kind: 'none' });
    expect(m.now()).toEqual({});
  });

  it('asks nothing without a saved session', async () => {
    const post = vi.fn();
    expect(await createRefresher(memory({}).store, post)()).toEqual({ kind: 'none' });
    expect(post).not.toHaveBeenCalled();
  });
});
