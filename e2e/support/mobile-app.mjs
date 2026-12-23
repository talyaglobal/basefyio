/**
 * The basefyio mobile app as seen from outside: starts a sign-in, drives the dashboard page in a browser, takes the
 * /mobile-callback link the way the phone does and exchanges its code. Used by scripts/mobile-signin-probe.mjs.
 * Flow and codes: docs/reference/mobile-api.md.
 */
import { randomBytes } from 'node:crypto';

/** Never print a token: compare sessions by these claims instead. */
export function claimsOf(jwt) {
  try {
    const { sid, session_state, typ, azp, exp, iat } = JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'));
    return { sid: sid ?? session_state ?? null, typ, azp, exp, iat };
  } catch {
    return { sid: null };
  }
}

export class MobileApp {
  /** `apiUrl`: the API's base with /api, for example https://api.basefyio.com/api. */
  constructor({ apiUrl, appUrl, platform = 'ios', version = '1.0.0', build = 1, deviceName = 'Sign-in probe' }) {
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.appUrl = appUrl.replace(/\/+$/, '');
    this.info = { platform, deviceName, appVersion: version };
    this.clientHeader = `${platform}/${version} (${build})`;
    this.tokens = null;
    this.deviceId = null;
  }

  /** One API request. Never throws on a status; `body` is the parsed answer. */
  async call(method, path, { body, token = this.tokens?.accessToken, client = this.clientHeader } = {}) {
    const res = await fetch(`${this.apiUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(client ? { 'x-basefyio-client': client } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text.slice(0, 200) };
    }
    return { status: res.status, body: parsed, code: parsed?.code, headers: res.headers };
  }

  async start() {
    this.nonce = randomBytes(32).toString('hex');
    return this.call('POST', '/auth/mobile/start', { token: null, client: null, body: { nonce: this.nonce, ...this.info } });
  }

  async exchange(code, { nonce = this.nonce, device } = {}) {
    const res = await this.call('POST', '/auth/mobile/exchange', { token: null, client: null, body: { code, nonce, ...(device ? { device } : {}) } });
    if (res.status === 200) {
      const { deviceId, ...tokens } = res.body;
      this.deviceId = deviceId;
      this.tokens = tokens;
    }
    return res;
  }

  /** As the guide asks: keeps the refresh token that comes back. */
  async refresh() {
    const res = await this.call('POST', '/auth/refresh', { token: null, client: null, body: { refreshToken: this.tokens.refreshToken } });
    if (res.body?.accessToken) this.tokens = { ...this.tokens, ...res.body };
    return res;
  }

  signOut(id = this.deviceId) {
    return this.call('DELETE', `/mobile/v1/devices/${id}`);
  }
}

/** Signs in on the dashboard's own form, when the page shows it. */
async function fillSignIn(page, { email, password }) {
  await page.locator('input[type="email"], input[name="email"]').first().fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.getByRole('button', { name: /^sign in$/i }).first().click();
}

/**
 * The user's part, in `context`: sign in when asked, Allow (or Deny), then the confirmation that makes the device's
 * session. `totp`: a function that returns a fresh authenticator code. `onProvider(page)`: signs in at the provider;
 * with it the "Use … instead" button is pressed when the page also offers a password.
 * Resolves with the callback's parameters and `way`: 'password', 'provider', 'denied' or 'expired'.
 */
export async function answerInBrowser(context, { authorizeUrl, appUrl, email, password, decision = 'allow', totp, onProvider, timeout = 60_000 }) {
  const page = await context.newPage();
  const callbackPattern = (url) => url.origin === new URL(appUrl).origin && url.pathname === '/mobile-callback';
  let resolveCallback;
  const callback = new Promise((resolve) => (resolveCallback = resolve));
  const visited = [];
  page.on('request', (r) => {
    if (!r.isNavigationRequest() || r.frame() !== page.mainFrame()) return;
    const url = new URL(r.url());
    visited.push(url);
    // The phone would take this link here. page.route() cannot: it does not see the target of a redirect.
    if (callbackPattern(url)) resolveCallback(url);
  });
  let way = decision === 'deny' ? 'denied' : null;
  let signedIn = false;
  let timer;
  try {
    const drive = (async () => {
      await page.goto(authorizeUrl);
      const allow = page.getByRole('button', { name: 'Allow', exact: true });
      const signIn = page.locator('input[type="email"], input[name="email"]').first();
      const expired = page.getByRole('heading', { name: 'Sign-in request expired' });
      await allow.or(signIn).or(expired).first().waitFor({ timeout });
      if (await signIn.isVisible()) {
        signedIn = true;
        await fillSignIn(page, { email, password });
        await allow.or(expired).first().waitFor({ timeout });
      }
      if (await expired.isVisible()) return 'expired';
      await page.getByRole('button', { name: decision === 'deny' ? 'Deny' : 'Allow', exact: true }).click();
      if (decision === 'deny') return null;
      const confirm = page.locator('#mobile-password');
      const first = await Promise.race([
        callback.then(() => 'callback'),
        page.waitForURL((u) => u.pathname.includes('/realms/'), { timeout }).then(() => 'provider', () => 'none'),
        confirm.waitFor({ timeout }).then(() => 'password', () => 'none'),
      ]);
      if (first === 'callback') return null;
      if (first === 'password' && !onProvider) {
        way = 'password';
        await confirm.fill(password);
        if (totp) await page.locator('#mobile-totp').fill(await totp());
        await page.getByRole('button', { name: 'Sign in to the app' }).click();
        return null;
      }
      way = 'provider';
      if (first === 'password') await page.getByRole('button', { name: /^Use .+ instead$/ }).click();
      await onProvider?.(page);
      return null;
    })();
    const failed = await drive;
    if (failed) return { error: failed, way: 'expired', signedIn, visited: visited.map((u) => u.pathname) };
    const url = await Promise.race([
      callback,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the browser never reached /mobile-callback (last page ${page.url().split('?')[0]})`)), timeout);
      }),
    ]);
    // Closing a page in the middle of a navigation can hang.
    await page.waitForURL(callbackPattern, { timeout: 15_000 }).catch(() => undefined);
    return {
      code: url.searchParams.get('code'),
      error: url.searchParams.get('error'),
      params: [...url.searchParams.keys()],
      way,
      signedIn,
      visited: visited.map((u) => u.pathname),
    };
  } finally {
    clearTimeout(timer);
    await page.close().catch(() => undefined);
  }
}

/** Ends the dashboard session of this browser, as the account menu's "Sign out" does on the server side. */
export async function signOutBrowser(context, appUrl) {
  const page = await context.newPage();
  try {
    await page.goto(`${appUrl.replace(/\/+$/, '')}/robots.txt`);
    return await page.evaluate(async () => (await fetch('/api/proxy/auth/logout', { method: 'POST', body: '{}' })).status);
  } finally {
    await page.close().catch(() => undefined);
  }
}
