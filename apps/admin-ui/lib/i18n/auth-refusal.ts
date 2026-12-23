type Details = Record<string, unknown>;

/** A refused request of a sign-in page: what `errorText` takes, with the code to decide by. */
export interface Refusal {
  message: string;
  code?: string;
  status?: number;
  details?: Details;
}

/**
 * LEGACY_SERVER_TEXT: the sentences of an API from before the error codes, which sends no code with them.
 * The dashboard and the API are released separately, so both answers have to give the same page.
 * Delete this table and its use below once every running API sends the codes
 * (apps/platform-api/src/common/errors/auth-errors.ts).
 */
const LEGACY_SERVER_TEXT: Readonly<Record<string, { code: string; details?: Details }>> = {
  'Invalid credentials': { code: 'INVALID_CREDENTIALS' },
  'Account is locked after too many failed attempts': { code: 'ACCOUNT_LOCKED' },
  'Account is locked after 10 failed attempts': { code: 'ACCOUNT_LOCKED' },
  'Invalid captcha answer': { code: 'CAPTCHA_INVALID' },
  'An account with this email already exists. Sign in with your password, or with Google or GitHub if you signed up that way.': {
    code: 'ACCOUNT_EXISTS',
  },
  'Please wait before requesting a new code': { code: 'SIGNUP_CODE_TOO_SOON' },
  'Password must be at least 8 characters long': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'min_length', minLength: 8 } },
  'password must be longer than or equal to 8 characters': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'min_length', minLength: 8 } },
  'newPassword must be longer than or equal to 8 characters': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'min_length', minLength: 8 } },
  'Password must include at least one uppercase letter': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'uppercase' } },
  'Password must include at least one lowercase letter': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'lowercase' } },
  'Password must include at least one number': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'number' } },
  'Password must include at least one punctuation character': { code: 'PASSWORD_TOO_WEAK', details: { rule: 'punctuation' } },
  'You must accept the Terms of Use, the Privacy Policy and the Data Notice': { code: 'TERMS_NOT_ACCEPTED' },
  'Verification code expired or not found. Please sign up again.': { code: 'SIGNUP_CODE_EXPIRED' },
  'Signup session expired. Please sign up again.': { code: 'SIGNUP_SESSION_EXPIRED' },
  'No pending signup found. Please sign up again.': { code: 'SIGNUP_NOT_FOUND' },
  'Invalid or expired reset link. Please request a new one.': { code: 'RESET_LINK_INVALID' },
  'User account not found.': { code: 'USER_ACCOUNT_NOT_FOUND' },
  'Forced password change is not required for this account': { code: 'PASSWORD_CHANGE_NOT_REQUIRED' },
  'Too many requests. Please try again later.': { code: 'RATE_LIMITED' },
  'ThrottlerException: Too Many Requests': { code: 'RATE_LIMITED' },
  'CLI session not found or expired': { code: 'CLI_SESSION_EXPIRED' },
  'Invalid unsubscribe link': { code: 'UNSUBSCRIBE_LINK_INVALID' },
};

/** The API's request validation gives these no code, in any version. `EMAIL_INVALID` exists only in this app. */
const UNCODED_VALIDATION = /^email (must be an email|should not be empty)$/;

/** `SOCIAL_LOGIN_ONLY:GOOGLE`: the provider is part of the text in every version of the API. */
const SOCIAL = /^(SOCIAL_LOGIN_ONLY|SOCIAL_PASSWORD_DISABLED)(?::(\w+))?$/;

/**
 * What a failed request of a sign-in page means. The `code` of the API decides; the texts above only
 * count when there is none. Pages compare `code` and give the result to `errorText`.
 *
 * Request validation answers with a list of messages. The first one is shown, as `details.rule` does.
 */
export function authRefusal(err: unknown): Refusal {
  const e = (err ?? {}) as Record<'message' | 'code' | 'status' | 'details', unknown>;
  // Without a code of its own the request layer copies the message, or the list of them, into `code`.
  const message = Array.isArray(e.code) ? String(e.code[0] ?? '') : typeof e.message === 'string' ? e.message : '';
  const refusal: Refusal = {
    message,
    ...(typeof e.code === 'string' && /^\w+$/.test(e.code) ? { code: e.code } : {}),
    ...(typeof e.status === 'number' ? { status: e.status } : {}),
    ...(e.details && typeof e.details === 'object' ? { details: e.details as Details } : {}),
  };

  const social = SOCIAL.exec(refusal.code ?? message);
  if (social) {
    // The request layer drops the details of a refused sign-in, so the text names the provider there.
    const provider = refusal.details?.provider ?? SOCIAL.exec(message)?.[2] ?? '';
    return { ...refusal, code: social[1], details: { ...refusal.details, provider } };
  }
  if (refusal.code) return refusal;
  if (UNCODED_VALIDATION.test(message)) return { ...refusal, code: 'EMAIL_INVALID' };
  const known = Object.prototype.hasOwnProperty.call(LEGACY_SERVER_TEXT, message) ? LEGACY_SERVER_TEXT[message] : undefined;
  return { ...refusal, ...known };
}
