import { BadRequestException } from '@nestjs/common';

/**
 * Input checks and Keycloak error mapping for project end-user sign-up
 * (#319, #332). Without them a missing email reached Keycloak's user search
 * as `undefined` (which matched an existing user and answered 409 "Email
 * already registered"), and a password the realm policy refused came back as
 * 500 "Failed to create user: Network response was not OK."
 */

const EMAIL_MAX = 254;
const NAME_MAX = 255;
// Pragmatic address check: one @, a non-empty local part, a dotted domain, no spaces.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface SignupInput {
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
}

/**
 * Characters Keycloak's default user profile refuses in a first or last name (its
 * `person-name-prohibited-characters` validator), control characters included. Checked here
 * because the realm's refusal reached the caller as 500 "Could not create the user right now"
 * (#565); names show up in e-mails, so no markup and no links.
 */
const NAME_PROHIBITED = /[<>&"\v$%!#?§;*~/\\|^=[\]{}()\p{Cc}]/u;
export const NAME_PROHIBITED_LIST = '< > & " $ % ! # ? § ; * ~ / \\ | ^ = [ ] { } ( )';

/** Why `value` cannot be the account's `field` (firstName, lastName), or null when it can. */
export function personNameProblem(value: string, field: string): string | null {
  if (NAME_PROHIBITED.test(value)) {
    return `${field} must not contain HTML, links or any of ${NAME_PROHIBITED_LIST}`;
  }
  return null;
}

function invalid(message: string, field: string): BadRequestException {
  return new BadRequestException({ message, code: 'validation_failed', details: { field } });
}

/** A 400 naming the field for every malformed sign-up body; the normalised input otherwise. */
export function validateSignupInput(body: unknown): SignupInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('Request body must be a JSON object with email and password', 'body');
  }
  const b = body as Record<string, unknown>;
  if (b.email === undefined || b.email === null || (typeof b.email === 'string' && !b.email.trim())) {
    throw invalid('email is required', 'email');
  }
  if (typeof b.email !== 'string') throw invalid('email must be a string', 'email');
  const email = b.email.trim();
  if (email.length > EMAIL_MAX) throw invalid(`email is too long (${EMAIL_MAX} characters at most)`, 'email');
  if (!EMAIL_RE.test(email)) throw invalid('email is not a valid address', 'email');

  if (b.password === undefined || b.password === null || b.password === '') {
    throw invalid('password is required', 'password');
  }
  if (typeof b.password !== 'string') throw invalid('password must be a string', 'password');

  const out: SignupInput = { email, password: b.password };
  for (const key of ['firstName', 'lastName'] as const) {
    const v = b[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') throw invalid(`${key} must be a string`, key);
    if (v.length > NAME_MAX) throw invalid(`${key} is too long (${NAME_MAX} characters at most)`, key);
    const problem = personNameProblem(v, key);
    if (problem) throw invalid(problem, key);
    out[key] = v;
  }
  return out;
}

/** Keycloak's password policy message keys, as the rule they state. */
const POLICY_MESSAGES: Record<string, (n: string | undefined) => string> = {
  invalidPasswordMinLengthMessage: (n) => `Password must be at least ${n ?? 'the required number of'} characters`,
  invalidPasswordMaxLengthMessage: (n) => `Password must be at most ${n ?? 'the allowed number of'} characters`,
  invalidPasswordMinDigitsMessage: (n) => `Password must contain at least ${n ?? '1'} digit${n && n !== '1' ? 's' : ''}`,
  invalidPasswordMinUpperCaseCharsMessage: (n) =>
    `Password must contain at least ${n ?? '1'} uppercase letter${n && n !== '1' ? 's' : ''}`,
  invalidPasswordMinLowerCaseCharsMessage: (n) =>
    `Password must contain at least ${n ?? '1'} lowercase letter${n && n !== '1' ? 's' : ''}`,
  invalidPasswordMinSpecialCharsMessage: (n) =>
    `Password must contain at least ${n ?? '1'} special character${n && n !== '1' ? 's' : ''}`,
  invalidPasswordNotUsernameMessage: () => 'Password must not be the same as the email address',
  invalidPasswordNotEmailMessage: () => 'Password must not be the same as the email address',
  invalidPasswordHistoryMessage: () => 'Password must not be one of the recently used passwords',
  invalidPasswordBlacklistedMessage: () => 'This password is too common; choose another one',
  invalidPasswordRegexPatternMessage: () => 'Password does not match the required pattern',
};

export interface KeycloakUserError {
  /** 400 for a refused password or address, 409 for an existing user. */
  status: 400 | 409;
  code: 'weak_password' | 'validation_failed' | 'user_already_exists';
  message: string;
  /** The profile field Keycloak refused, when it named one (firstName, lastName). */
  field?: string;
}

/** User-profile messages Keycloak answers for a refused name, as the rule they state. */
const PROFILE_FIELD_MESSAGES: Record<string, (field: string) => string> = {
  'error-person-name-invalid-character': (f) => `${f} must not contain HTML, links or any of ${NAME_PROHIBITED_LIST}`,
  'error-invalid-length': (f) => `${f} is too long (${NAME_MAX} characters at most)`,
  'error-invalid-length-too-long': (f) => `${f} is too long (${NAME_MAX} characters at most)`,
};

/** The first user-profile field error in a Keycloak answer (`{ field, errorMessage }` or `{ errors: [...] }`). */
function profileFieldError(data: any): KeycloakUserError | null {
  const entries: any[] = Array.isArray(data?.errors) ? data.errors : [data];
  for (const e of entries) {
    const field = typeof e?.field === 'string' ? e.field : '';
    const key = typeof e?.errorMessage === 'string' ? e.errorMessage : '';
    if (!field || field === 'email' || field === 'username') continue;
    const describe = PROFILE_FIELD_MESSAGES[key];
    if (describe) return { status: 400, code: 'validation_failed', message: describe(field), field };
  }
  return null;
}

/** The first rule of a realm password policy (`digits(1) and upperCase(1)`) that `password` misses. */
function unmetPasswordRule(policy: string, password: string): string | null {
  const rules: [string, RegExp | null, string][] = [
    ['length', null, 'invalidPasswordMinLengthMessage'],
    ['upperCase', /\p{Lu}/gu, 'invalidPasswordMinUpperCaseCharsMessage'],
    ['lowerCase', /\p{Ll}/gu, 'invalidPasswordMinLowerCaseCharsMessage'],
    ['digits', /\p{Nd}/gu, 'invalidPasswordMinDigitsMessage'],
    ['specialChars', /[^\p{L}\p{Nd}]/gu, 'invalidPasswordMinSpecialCharsMessage'],
  ];
  for (const [name, chars, messageKey] of rules) {
    const needed = new RegExp(`\\b${name}\\((\\d+)\\)`).exec(policy)?.[1];
    if (!needed) continue;
    const have = chars ? (password.match(chars) ?? []).length : password.length;
    if (have < Number(needed)) return POLICY_MESSAGES[messageKey](needed);
  }
  return null;
}

/**
 * What a Keycloak user-create (or password-set) failure means for the caller,
 * or null when it is not the caller's input (Keycloak down, our credentials).
 */
export function classifyKeycloakUserError(
  err: any,
  /** What was sent, so a refusal that names no rule can still be explained. */
  attempt?: { password?: string; passwordPolicy?: string },
): KeycloakUserError | null {
  const status: number | undefined = err?.response?.status ?? err?.responseData?.status ?? err?.status;
  const data = err?.responseData ?? err?.response?.data ?? {};
  const key: string =
    (typeof data?.errorMessage === 'string' && data.errorMessage) ||
    (typeof data?.error === 'string' && data.error) ||
    (typeof err?.message === 'string' ? err.message : '');
  const params: unknown[] = Array.isArray(data?.params) ? data.params : [];
  const policyKey = Object.keys(POLICY_MESSAGES).find((k) => key.includes(k));
  if (policyKey) {
    const fromParams = params.find((p) => /^\d+$/.test(String(p)));
    const fromText = /(\d+)/.exec(String(data?.error_description ?? ''))?.[1];
    return {
      status: 400,
      code: 'weak_password',
      message: POLICY_MESSAGES[policyKey]((fromParams as string | undefined) ?? fromText),
    };
  }
  if (status === 409) return { status: 409, code: 'user_already_exists', message: 'Email already registered' };
  // A name the realm's user profile refused (#565): a 400 naming the field, not a 500.
  const profile = profileFieldError(data);
  if (profile) return profile;
  if (status === 400 && /email/i.test(key)) {
    return { status: 400, code: 'validation_failed', message: 'email is not a valid address' };
  }
  // Creating a user with a refused password answers only "Password policy not met" (#319).
  if (status === 400 || /password policy not met/i.test(key)) {
    const rule = attempt?.password ? unmetPasswordRule(attempt.passwordPolicy ?? '', attempt.password) : null;
    if (rule) return { status: 400, code: 'weak_password', message: rule };
    if (/password policy not met/i.test(key)) {
      return { status: 400, code: 'weak_password', message: "Password does not meet this project's password policy" };
    }
  }
  return null;
}

/** The realm calls {@link setRealmPassword} needs. */
interface PasswordRealm {
  resetRealmUserPassword(realm: string, userId: string, password: string): Promise<void>;
  getRealmPolicies(realm: string): Promise<{ passwordPolicy?: string }>;
}

/**
 * Sets a user's password. A password the realm's policy refuses is reported through `refuse` with the
 * rule it misses; Keycloak's own answer to it would reach the caller as a 500.
 */
export async function setRealmPassword(
  keycloak: PasswordRealm,
  realm: string,
  userId: string,
  password: string,
  refuse: (message: string) => Error,
): Promise<void> {
  try {
    await keycloak.resetRealmUserPassword(realm, userId, password);
  } catch (err) {
    const policies = await Promise.resolve()
      .then(() => keycloak.getRealmPolicies(realm))
      .catch(() => null);
    const known = classifyKeycloakUserError(err, { password, passwordPolicy: policies?.passwordPolicy });
    if (known?.code === 'weak_password') throw refuse(known.message);
    throw err;
  }
}
