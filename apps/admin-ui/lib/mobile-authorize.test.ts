import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import {
  dropQuery,
  forgetMobileLogin,
  isMobileCallbackUrl,
  mobileAuthorizePath,
  mobileCallback,
  rememberMobileLogin,
  pendingMobileLogin,
} from './mobile-authorize';

const STATE = 'a'.repeat(32);
const CODE = 'b'.repeat(64);

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('the pending mobile sign-in of a tab', () => {
  it('brings the user back until the request page takes over', () => {
    const s = memory();
    expect(pendingMobileLogin(s)).toBeNull();
    rememberMobileLogin(mobileAuthorizePath(STATE, true), s);
    expect(pendingMobileLogin(s)).toBe(`/mobile-authorize?state=${STATE}&retried=1`);
    expect(pendingMobileLogin(s)).toBe(`/mobile-authorize?state=${STATE}&retried=1`);
    forgetMobileLogin(s);
    expect(pendingMobileLogin(s)).toBeNull();
  });

  it('is forgotten after 15 minutes', () => {
    const s = memory();
    rememberMobileLogin(mobileAuthorizePath(STATE), s, 0);
    expect(pendingMobileLogin(s, 15 * 60 * 1000 + 1)).toBeNull();
  });

  it.each(['//evil.example', 'https://evil.example/mobile-authorize?state=' + STATE, '/dashboard', '/mobile-authorize?state=x'])(
    'never leads anywhere else: %s',
    (path) => {
      const s = memory();
      rememberMobileLogin(path, s);
      expect(pendingMobileLogin(s)).toBeNull();
    },
  );
});

describe('isMobileCallbackUrl', () => {
  const origin = 'https://app.example';
  it('accepts only /mobile-callback on this dashboard', () => {
    expect(isMobileCallbackUrl(`${origin}/mobile-callback?code=${CODE}`, origin)).toBe(true);
    for (const bad of [
      `https://evil.example/mobile-callback?code=${CODE}`,
      `${origin}/login`,
      `${origin}.evil.example/mobile-callback`,
      'javascript:alert(1)',
      `http://127.0.0.1:5000/callback?code=${CODE}`,
      '',
    ]) {
      expect(isMobileCallbackUrl(bad, origin)).toBe(false);
    }
  });
});

describe('mobileCallback', () => {
  const of = (q: string) => mobileCallback(new URLSearchParams(q));
  it('hands the code to the app and passes nothing else on', () => {
    expect(of(`code=${CODE}&x=1`)).toEqual({ kind: 'code', appUrl: `basefyio://auth/callback?code=${CODE}` });
  });
  it('keeps the reasons it knows; anything else is a sign-in that did not finish', () => {
    for (const kind of ['access_denied', 'account_locked', 'too_many_attempts', 'wrong_account', 'no_sign_in_method']) {
      expect(of(`error=${kind}`)).toEqual({ kind, appUrl: `basefyio://auth/callback?error=${kind}` });
    }
    for (const q of ['', 'code=<script>', 'error=Call+0800+now', 'error=toString']) {
      expect(of(q)).toEqual({ kind: 'session_not_created', appUrl: 'basefyio://auth/callback?error=session_not_created' });
    }
  });
});

describe('the pages of the mobile sign-in', () => {
  it('the code leaves the address and the history entry, also past the replaceState of Next.js', () => {
    class BrowserHistory {
      state: unknown = { __PRIVATE_NEXTJS_INTERNALS_TREE: { renderedSearch: `?code=${CODE}` } };
      url = `/mobile-callback?code=${CODE}`;
      replaceState(state: unknown, _title: string, url: string) {
        Object.assign(this, { state, url });
      }
    }
    const history = new BrowserHistory();
    // Next.js puts one of its own on the object, which copies its part of the old state over.
    history.replaceState = (state, title, url) =>
      BrowserHistory.prototype.replaceState.call(history, { ...(state as object), ...(history.state as object) }, title, url);
    dropQuery({ history, location: { pathname: '/mobile-callback', search: `?code=${CODE}` } } as never);
    expect(history.url).toBe('/mobile-callback');
    expect(history.state).toBeNull();
  });

  it.each(['/mobile-authorize', '/mobile-callback'])('%s is never stored and sends no referrer', async (page) => {
    const config = createRequire(import.meta.url)('../next.config.js');
    const rules: Array<{ source: string; headers: Array<{ key: string; value: string }> }> = await config.headers();
    // The last matching rule wins in Next.js.
    const sent = new Map(
      rules
        .filter(({ source }) => source === page || source === '/(.*)' || source.startsWith('/((?!'))
        .flatMap(({ headers }) => headers.map(({ key, value }) => [key.toLowerCase(), value] as const)),
    );
    expect(sent.get('cache-control')).toBe('no-store');
    expect(sent.get('referrer-policy')).toBe('no-referrer');
    expect(sent.get('x-frame-options')).toBe('SAMEORIGIN');
  });
});
