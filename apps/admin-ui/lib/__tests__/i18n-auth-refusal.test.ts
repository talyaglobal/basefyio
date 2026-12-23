import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import auth from '../../messages/en/auth.json';
import errors from '../../messages/en/errors.json';
import { authRefusal } from '@/lib/i18n/auth-refusal';
import { messageFallback } from '@/lib/i18n/config';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';

const onError = vi.fn();
const t = createTranslator({ locale: 'en', messages: { errors }, namespace: 'errors', onError, getMessageFallback: messageFallback } as never) as unknown as Translator<'errors'>;
const read = (path: string) => readFileSync(join(__dirname, path), 'utf8');
const apiErrors = read('../../../platform-api/src/common/errors/auth-errors.ts');

type Answer = { message: string | string[]; code?: string; details?: object };

/** The error request() in lib/api.ts throws for an answer: no code copies the message, a refused sign-in has no details. */
function thrown({ message, code, details }: Answer, status: number): Error {
  const err = new Error(message as string);
  return Object.assign(err, { code: code || message, status }, status === 401 ? {} : { details });
}
const shown = (answer: Answer, status = 400) => errorText(authRefusal(thrown(answer, status)), t, { fallback: 'FALLBACK' });

const EXISTS = 'An account with this email already exists. Sign in with your password, or with Google or GitHub if you signed up that way.';
const RATE = 'Too many requests. Please try again later.';
const google = 'Please sign in with Google.';
const signup = '../../app/signup/page.tsx';
const reset = '../../app/reset-password/page.tsx';
const setNew = '../../app/set-new-password/page.tsx';
const pages = ['../../app/login/page.tsx', signup, '../../app/forgot-password/page.tsx', reset, setNew];

/** Shown from the `errors` catalog: status, the new answer, the text on screen (default: the server's sentence), the pages. */
const fromCatalog: Array<[number, Answer & { code: string }, string | undefined, string[]]> = [
  [401, { code: 'SOCIAL_LOGIN_ONLY', message: 'SOCIAL_LOGIN_ONLY:GOOGLE', details: { provider: 'GOOGLE' } }, `Unauthorized. This account was created with Google. ${google}`, pages.slice(0, 1)],
  [401, { code: 'SOCIAL_LOGIN_ONLY', message: 'SOCIAL_LOGIN_ONLY:GITHUB', details: { provider: 'GITHUB' } }, 'Unauthorized. This account was created with GitHub. Please sign in with GitHub.', pages.slice(0, 1)],
  [401, { code: 'SOCIAL_LOGIN_ONLY', message: 'SOCIAL_LOGIN_ONLY:GITLAB', details: { provider: 'GITLAB' } }, 'Unauthorized. This account was created with another sign-in service. Please sign in with that service.', pages.slice(0, 1)],
  [409, { code: 'ACCOUNT_EXISTS', message: EXISTS }, undefined, [signup]],
  [400, { code: 'SIGNUP_CODE_TOO_SOON', message: 'Please wait before requesting a new code' }, undefined, [signup]],
  [400, { code: 'TERMS_NOT_ACCEPTED', message: ['You must accept the Terms of Use, the Privacy Policy and the Data Notice'] }, undefined, [signup]],
  [400, { code: 'SIGNUP_CODE_EXPIRED', message: 'Verification code expired or not found. Please sign up again.' }, undefined, [signup]],
  [400, { code: 'SIGNUP_SESSION_EXPIRED', message: 'Signup session expired. Please sign up again.' }, undefined, [signup]],
  [400, { code: 'SIGNUP_NOT_FOUND', message: 'No pending signup found. Please sign up again.' }, undefined, [signup]],
  [400, { code: 'RESET_LINK_INVALID', message: 'Invalid or expired reset link. Please request a new one.' }, undefined, [reset]],
  [400, { code: 'USER_ACCOUNT_NOT_FOUND', message: 'User account not found.' }, undefined, [reset]],
  [400, { code: 'SOCIAL_PASSWORD_DISABLED', message: 'SOCIAL_PASSWORD_DISABLED:GOOGLE', details: { provider: 'GOOGLE' } }, `This account signs in with Google, so its password can't be changed here. ${google}`, [reset]],
  [400, { code: 'SOCIAL_PASSWORD_DISABLED', message: 'SOCIAL_PASSWORD_DISABLED:GITHUB', details: { provider: 'GITHUB' } }, "This account signs in with GitHub, so its password can't be changed here. Please sign in with GitHub.", [reset]],
  [400, { code: 'SOCIAL_PASSWORD_DISABLED', message: 'SOCIAL_PASSWORD_DISABLED:GITLAB', details: { provider: 'GITLAB' } }, "This account signs in with another service, so its password can't be changed here. Please sign in with that service.", [reset]],
  [400, { code: 'PASSWORD_CHANGE_NOT_REQUIRED', message: 'Forced password change is not required for this account' }, undefined, [setNew]],
  [429, { code: 'RATE_LIMITED', message: RATE, details: { retryAfterSeconds: 41 } }, undefined, pages],
  [429, { code: 'RATE_LIMITED', message: RATE }, undefined, pages],
  [429, { code: 'RATE_LIMITED', message: 'ThrottlerException: Too Many Requests', details: { retryAfterSeconds: 12 } }, RATE, pages],
  ...(
    [
      [{ rule: 'min_length', minLength: 8 }, 'Password must be at least 8 characters long'],
      [{ rule: 'uppercase' }, 'Password must include at least one uppercase letter'],
      [{ rule: 'lowercase' }, 'Password must include at least one lowercase letter'],
      [{ rule: 'number' }, 'Password must include at least one number'],
      [{ rule: 'punctuation' }, 'Password must include at least one punctuation character'],
    ] as const
  ).flatMap(([details, text]): Array<[number, Answer & { code: string }, string | undefined, string[]]> => [
    [400, { code: 'PASSWORD_TOO_WEAK', message: text, details }, undefined, [signup, reset, setNew]],
    [400, { code: 'PASSWORD_TOO_WEAK', message: [text], details: { ...details, rules: [details.rule] } }, undefined, [signup, reset, setNew]],
    [400, { code: 'PASSWORD_TOO_WEAK', message: [text, 'Password must include …'], details: { ...details, rules: [details.rule, 'x'] } }, text, [signup, reset, setNew]],
  ]),
  ...['password', 'newPassword'].map((field): [number, Answer & { code: string }, string, string[]] => [
    400,
    { code: 'PASSWORD_TOO_WEAK', message: [`${field} must be longer than or equal to 8 characters`], details: { rule: 'min_length', minLength: 8, rules: ['min_length'] } },
    'Password must be at least 8 characters long',
    [field === 'password' ? reset : setNew],
  ]),
];

/** The page has its own text or its own screen for these and compares the code. */
const byPage: Array<[number, Answer & { code: string }, string]> = [
  [401, { code: 'INVALID_CREDENTIALS', message: 'Invalid credentials' }, '../../app/login/page.tsx'],
  [401, { code: 'ACCOUNT_LOCKED', message: 'Account is locked after too many failed attempts', details: { maxAttempts: 10 } }, '../../app/login/page.tsx'],
  [401, { code: 'ACCOUNT_LOCKED', message: 'Account is locked after 10 failed attempts', details: { maxAttempts: 10 } }, '../../app/login/page.tsx'],
  [401, { code: 'ACCOUNT_INACTIVE', message: 'ACCOUNT_INACTIVE' }, '../../app/login/page.tsx'],
  [401, { code: 'CAPTCHA_INVALID', message: 'Invalid captcha answer' }, '../../app/login/page.tsx'],
  [409, { code: 'ACCOUNT_EXISTS', message: EXISTS }, signup],
  [404, { code: 'CLI_SESSION_EXPIRED', message: 'CLI session not found or expired' }, '../cli-authorize-error.ts'],
  [400, { code: 'UNSUBSCRIBE_LINK_INVALID', message: 'Invalid unsubscribe link' }, '../../app/unsubscribe/page.tsx'],
];

describe('refusals of the sign-in pages: the answer of the API with codes and of the one without', () => {
  it.each(fromCatalog)('%i %j', (status, answer, text, where) => {
    onError.mockClear();
    const expected = text ?? ([answer.message].flat()[0] as string);
    expect(shown(answer, status)).toBe(expected);
    expect(shown({ message: answer.message }, status)).toBe(expected);
    expect(onError).not.toHaveBeenCalled();
    for (const page of where) {
      const calls = read(page).match(/errorText\([^,]+,/g) ?? [];
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(call).toMatch(/^errorText\((authRefusal\(err\)|refusal),$/);
    }
  });

  it.each(byPage)('%i %j is decided by code in %s', (status, answer, file) => {
    expect(authRefusal(thrown(answer, status)).code).toBe(answer.code);
    expect(authRefusal(thrown({ message: answer.message }, status)).code).toBe(answer.code);
    expect(read(file)).toContain(`ode === '${answer.code}'`);
  });

  it('covers every code of the API', () => {
    const codes = new Set([...apiErrors.matchAll(/(?:body\(|code: )'([A-Z_]+)'/g)].map((m) => m[1]).concat('RATE_LIMITED'));
    expect(codes.size).toBeGreaterThan(15);
    const covered = new Set([...fromCatalog, ...byPage].map(([, a]) => a.code));
    // These two had a code before; the API without codes gave both the first one.
    expect([...codes].filter((c) => !covered.has(c)).sort()).toEqual(['SIGNUP_RELOAD_REQUIRED', 'SIGNUP_REQUEST_REPLACED']);
    for (const code of ['SIGNUP_RELOAD_REQUIRED', 'SIGNUP_REQUEST_REPLACED'] as const) {
      expect(apiErrors).toContain(errors[code]);
      expect(shown({ code, message: errors[code] })).toBe(errors[code]);
    }
  });

  it('knows only sentences the API really sends', () => {
    const source = read('../i18n/auth-refusal.ts');
    const table = source.slice(source.indexOf('const LEGACY_SERVER_TEXT'), source.indexOf('\n};'));
    const sentences = [...table.matchAll(/^ {2}'(.+?)': \{/gm)].map((m) => m[1]);
    expect(sentences.length).toBeGreaterThan(20);
    const elsewhere = [/must be longer than or equal to 8/, /^Too many requests/, /^Throttler/, /^Account is locked after 10/, /at least 8 characters long/];
    for (const s of sentences) if (!elsewhere.some((e) => e.test(s))) expect(apiErrors).toContain(`'${s}'`);
  });
});

describe('authRefusal', () => {
  it('goes by the code, not by the sentence', () => {
    expect(authRefusal(thrown({ message: 'Invalid credentials', code: 'BRAND_NEW' }, 400)).code).toBe('BRAND_NEW');
    expect(shown({ message: 'A new sentence', code: 'BRAND_NEW' })).toBe('A new sentence');
  });

  it('leaves an unknown sentence, a network failure and no error at all as they are', () => {
    expect(shown({ message: 'Failed to create account: x' }, 500)).toBe('Failed to create account: x');
    expect(errorText(authRefusal(new Error('Request timed out — the server may be restarting. Try again shortly.')), t)).toBe(errors.REQUEST_TIMED_OUT);
    expect(shown({ message: 'Request failed: 502' }, 502)).toBe('Request failed: 502');
    for (const err of [undefined, null, {}, 'text', new Error('')]) expect(errorText(authRefusal(err), t, { fallback: 'FALLBACK' })).toBe('FALLBACK');
    expect(authRefusal(new Error('constructor')).code).toBeUndefined();
  });

  it('shows the first message of a validation answer without a code', () => {
    expect(shown({ message: ['email must be an email'] })).toBe(auth.signup.emailInvalid);
    expect(shown({ message: ['email must be an email', 'Password must include at least one number'] })).toBe(auth.signup.emailInvalid);
    expect(shown({ message: ['firstName must be a string', 'lastName must be a string'] })).toBe('firstName must be a string');
  });

  it('has a sentence for a provider the answer does not name', () => {
    expect(shown({ message: 'SOCIAL_LOGIN_ONLY', code: 'SOCIAL_LOGIN_ONLY' }, 401)).toMatch(/another sign-in service/);
  });
});

describe('errorText without the details a message needs', () => {
  it.each(['production', 'test'])('shows the sentence of the server, never a key or nothing (%s)', (env) => {
    vi.stubEnv('NODE_ENV', env);
    const sentence = 'Password must be at least 8 characters long';
    for (const details of [undefined, {}, { rule: 'min_length' }, { rule: null }]) {
      expect(errorText(Object.assign(new Error(sentence), { code: 'PASSWORD_TOO_WEAK', details }), t)).toBe(sentence);
    }
    for (const code of ['SOCIAL_LOGIN_ONLY', 'SOCIAL_PASSWORD_DISABLED', 'auth_service_unavailable']) {
      expect(errorText(Object.assign(new Error('Sentence.'), { code }), t)).toBe('Sentence.');
    }
    vi.unstubAllEnvs();
  });
});
