import {
  OAUTH_STATE_TTL_MS,
  decodeOAuthState,
  encodeOAuthState,
  platformReturnOrigins,
  safeReturnUrl,
} from './oauth-redirect';

const APP = 'https://app.basefyio.com';
const ADMIN = 'https://admin.basefyio.com';
const ORIGINS = [APP, ADMIN];

describe('safeReturnUrl', () => {
  it.each([
    '@evil.com',
    ':@evil.com',
    'user:pass@evil.com',
    '.evil.com',
    '//evil.com',
    '///evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    'https:evil.com',
    'https:/evil.com',
    'https:\\\\evil.com',
    'https://evil.com/',
    'HTTPS://EVIL.COM/',
    'https://app.basefyio.com.evil.com/',
    'https://app.basefyio.com@evil.com/',
    'https://app.basefyio.com%40evil.com/',
    'https://user@app.basefyio.com/',
    'https://user:pw@app.basefyio.com/',
    'http://app.basefyio.com/',
    'https://app.basefyio.com:8443/',
    'https://app.basefyio.com//evil.com',
    'https://app.basefyio.com/\\evil.com',
    'javascript:alert(1)',
    'data:text/html,x',
    'ftp://app.basefyio.com/',
    '%2f%2fevil.com',
    '/%2f%2fevil.com',
    '/%2F%2Fevil.com',
    '/%252f%252fevil.com',
    '/%5cevil.com',
    '/%5Cevil.com',
    '/%40evil.com',
    '/%E0%A4%A',
    '/@evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '/%09/evil.com',
    '/%0a/evil.com',
    '/\u0000/evil.com',
    '/\u0085/evil.com',
    '\t//evil.com',
    ' /login',
    'evil.com',
    'login',
    '',
    `/${'a'.repeat(3000)}`,
  ])('rejects %j', (raw) => {
    expect(safeReturnUrl(raw, ORIGINS)).toBeNull();
  });

  it.each([null, undefined, 42, {}, ['/login'], { toString: () => '/login' }])('rejects a non-string %j', (raw) => {
    expect(safeReturnUrl(raw, ORIGINS)).toBeNull();
  });

  it.each([
    ['/', `${APP}/`],
    ['/login', `${APP}/login`],
    ['/dashboard/projects?tab=1', `${APP}/dashboard/projects?tab=1`],
    ['/login?next=%2Fdashboard%2Faccount%3Fmfa%3Denrolled', `${APP}/login?next=%2Fdashboard%2Faccount%3Fmfa%3Denrolled`],
    [`${APP}/login`, `${APP}/login`],
    [`${APP}/signup`, `${APP}/signup`],
    [`${ADMIN}/login`, `${ADMIN}/login`],
    [`${APP}/login#old`, `${APP}/login`],
  ])('accepts %j as %s', (raw, expected) => {
    expect(safeReturnUrl(raw, ORIGINS)?.toString()).toBe(expected);
  });

  it('refuses everything when no origin is configured', () => {
    expect(safeReturnUrl('/login', [])).toBeNull();
  });
});

describe('platformReturnOrigins', () => {
  it('takes the app and admin origins, ignoring paths and bad values', () => {
    expect(platformReturnOrigins(`${APP}/x/`, `${ADMIN}/`)).toEqual([APP, ADMIN]);
    expect(platformReturnOrigins(APP, 'not a url')).toEqual([APP]);
    expect(platformReturnOrigins(APP, '')).toEqual([APP]);
  });
});

describe('signed OAuth state', () => {
  it('round-trips the return address and the enrolment flag', () => {
    expect(decodeOAuthState(encodeOAuthState({ redirectTo: `${APP}/login` }))).toEqual({
      redirectTo: `${APP}/login`,
      mfaEnroll: false,
    });
    expect(decodeOAuthState(encodeOAuthState({ redirectTo: '/login', mfaEnroll: true }))).toEqual({
      redirectTo: '/login',
      mfaEnroll: true,
    });
  });

  it('rejects the old unsigned state an attacker can write', () => {
    const forged = Buffer.from(JSON.stringify({ redirectTo: '@evil.com' })).toString('base64url');
    expect(decodeOAuthState(forged)).toBeNull();
    expect(decodeOAuthState(`${forged}.`)).toBeNull();
    expect(decodeOAuthState(`${forged}.AAAA`)).toBeNull();
  });

  it('rejects a state whose payload was changed after signing', () => {
    const good = encodeOAuthState({ redirectTo: '/login' });
    const mac = good.split('.')[1];
    const swapped = Buffer.from(JSON.stringify({ redirectTo: '@evil.com', iat: Date.now() })).toString('base64url');
    expect(decodeOAuthState(`${swapped}.${mac}`)).toBeNull();
  });

  it('rejects an expired state and one from the future', () => {
    const now = Date.now();
    expect(decodeOAuthState(encodeOAuthState({ redirectTo: '/' }, now - OAUTH_STATE_TTL_MS - 1), now)).toBeNull();
    expect(decodeOAuthState(encodeOAuthState({ redirectTo: '/' }, now + 5 * 60_000), now)).toBeNull();
    expect(decodeOAuthState(encodeOAuthState({ redirectTo: '/' }, now - 1000), now)).not.toBeNull();
  });

  it('rejects non-strings and junk', () => {
    for (const s of [undefined, null, 1, '', '.', 'a.b.c', 'x'.repeat(9000)]) {
      expect(decodeOAuthState(s)).toBeNull();
    }
  });
});
