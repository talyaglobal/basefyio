import { SourceError } from '../source';
import { connectFailure, connectFailureReason, openWithUniformFailure, SOURCE_CONNECT_FAILED } from './connect-failure';

describe('openWithUniformFailure', () => {
  const elapsed = async (p: Promise<unknown>) => {
    const t = Date.now();
    await p.catch(() => undefined);
    return Date.now() - t;
  };

  it('a fast failure before sign-in waits until the total time, and keeps its reason', async () => {
    const err = await openWithUniformFailure(async () => {
      throw connectFailure('dial:not_allowed');
    }, { totalMs: 300 }).catch((e) => e);
    expect(err).toMatchObject({ code: 'unreachable', message: SOURCE_CONNECT_FAILED });
    expect(connectFailureReason(err)).toBe('dial:not_allowed');
    expect(await elapsed(openWithUniformFailure(async () => Promise.reject(connectFailure('tls')), { totalMs: 300 }))).toBeGreaterThanOrEqual(290);
  });

  it('a slow one is cut at the total time, and a session that lands later is closed', async () => {
    const close = jest.fn();
    let land!: (v: string) => void;
    const slow = new Promise<string>((r) => (land = r));
    const t = Date.now();
    const err = await openWithUniformFailure(() => slow, { totalMs: 200, close }).catch((e) => e);
    expect(Date.now() - t).toBeGreaterThanOrEqual(190);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(err).toMatchObject({ code: 'unreachable', message: SOURCE_CONNECT_FAILED });
    expect(connectFailureReason(err)).toBe('deadline');
    land('session');
    await new Promise((r) => setImmediate(r));
    expect(close).toHaveBeenCalledWith('session');
  });

  it('refused, unresolvable, TLS and silent failures all answer after the same time', async () => {
    const times = await Promise.all(
      ['dial:not_allowed', 'dial:unresolvable', 'tls', 'network'].map((reason, i) =>
        elapsed(
          openWithUniformFailure(
            () => new Promise((_, reject) => setTimeout(() => reject(connectFailure(reason)), i * 60)),
            { totalMs: 300 },
          ),
        ),
      ),
    );
    times.push(await elapsed(openWithUniformFailure(() => new Promise(() => undefined), { totalMs: 300 })));
    for (const t of times) {
      expect(t).toBeGreaterThanOrEqual(290);
      expect(t).toBeLessThan(450);
    }
  });

  it('success and failures after sign-in answer at once', async () => {
    expect(await elapsed(openWithUniformFailure(async () => 'ok', { totalMs: 5000 }))).toBeLessThan(100);
    const auth = openWithUniformFailure(async () => Promise.reject(new SourceError('auth_failed', 'bad login')), { totalMs: 5000 });
    expect(await elapsed(auth)).toBeLessThan(100);
  });
});
