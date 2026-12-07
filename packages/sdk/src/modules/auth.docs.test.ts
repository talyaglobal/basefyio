import { describe, expect, it } from 'vitest';
import { AuthClient } from './auth';

// The SDK compiles without Node's types; the test itself runs under Node.
const { readFileSync } = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
  readFileSync(path: URL, encoding: 'utf8'): string;
};

/**
 * #248: the SDK had signInAnonymously, upgradeAnonymous and the MFA methods,
 * but the public docs (docs.basefyio.com) did not name them. These methods and
 * their endpoints must stay on the published pages, not only in docs/reference.
 */
const page = (p: string) =>
  readFileSync(new URL(`../../../../apps/website/src/app/docs/${p}/page.tsx`, import.meta.url), 'utf8');

const METHODS = ['signInAnonymously', 'upgradeAnonymous', 'isAnonymous', 'signOut', 'enrollMfa', 'verifyMfaEnrollment', 'verifyMfa'];
const ENDPOINTS = [
  '/api/rest/v1/auth/signin/anonymous',
  '/api/rest/v1/auth/anonymous/upgrade',
  '/api/rest/v1/auth/signout',
  '/api/rest/v1/auth/mfa/enroll',
  '/api/rest/v1/auth/mfa/challenge',
];

describe('public docs for anonymous sign-in, sign-out and MFA', () => {
  it.each(METHODS)('%s exists in the SDK and on the SDK docs page', (method) => {
    expect(typeof (AuthClient.prototype as any)[method]).toBe('function');
    expect(page('sdk')).toContain(`${method}(`);
  });

  it.each(ENDPOINTS)('%s is on the API and Auth docs pages', (endpoint) => {
    expect(page('api')).toContain(endpoint);
    expect(page('auth')).toContain(endpoint);
  });

  it('the Auth guide shows the SDK calls', () => {
    const auth = page('auth');
    expect(auth).toContain('bf.auth.signInAnonymously()');
    expect(auth).toContain('bf.auth.upgradeAnonymous(');
    expect(auth).toContain('bf.auth.signOut(');
  });
});
