import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * The refusals the sign-in pages show, each with a stable `code` next to its English sentence, so a page
 * can show its own text. `AllExceptionsFilter` copies `code` and `details` into the body.
 *
 * Codes are UPPER_SNAKE_CASE, name the situation and never change. A variable part of the sentence goes
 * into `details`. Convention and table of use: docs/ops/i18n-guards.md, "Error codes".
 */
interface ErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}
const body = (code: string, message: string, details?: Record<string, unknown>): ErrorBody => ({
  code,
  message,
  ...(details ? { details } : {}),
});

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_RULES = {
  min_length: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`,
  uppercase: 'Password must include at least one uppercase letter',
  lowercase: 'Password must include at least one lowercase letter',
  number: 'Password must include at least one number',
  punctuation: 'Password must include at least one punctuation character',
} as const;
export type PasswordRule = keyof typeof PASSWORD_RULES;

const passwordDetails = (rule: PasswordRule) => (rule === 'min_length' ? { rule, minLength: PASSWORD_MIN_LENGTH } : { rule });
const TERMS = 'You must accept the Terms of Use, the Privacy Policy and the Data Notice';

/**
 * class-validator options of the rules a sign-in page can show: the same code as the service gives
 * (`CodedValidationPipe`). class-validator merges the contexts of all `@Matches` of a property, whichever
 * failed, so the context is the same for every rule and the pipe picks the details by the message.
 */
const PASSWORD_CONTEXT = {
  code: 'PASSWORD_TOO_WEAK',
  detailsByMessage: Object.fromEntries((Object.keys(PASSWORD_RULES) as PasswordRule[]).map((rule) => [PASSWORD_RULES[rule], passwordDetails(rule)])),
};
export const passwordRule = (rule: PasswordRule) => ({ message: PASSWORD_RULES[rule], context: PASSWORD_CONTEXT });
/** For a `@MinLength` that keeps the validator's own message. */
export const minLengthContext = { code: 'PASSWORD_TOO_WEAK', details: passwordDetails('min_length') };
export const termsRule = { message: TERMS, context: { code: 'TERMS_NOT_ACCEPTED' } };

export const authError = {
  invalidCredentials: () => body('INVALID_CREDENTIALS', 'Invalid credentials'),
  locked: (maxAttempts: number) => body('ACCOUNT_LOCKED', 'Account is locked after too many failed attempts', { maxAttempts }),
  lockedNow: (maxAttempts: number) => body('ACCOUNT_LOCKED', `Account is locked after ${maxAttempts} failed attempts`, { maxAttempts }),
  inactive: () => body('ACCOUNT_INACTIVE', 'ACCOUNT_INACTIVE'),
  socialLoginOnly: (provider: string) => body('SOCIAL_LOGIN_ONLY', `SOCIAL_LOGIN_ONLY:${provider.toUpperCase()}`, { provider: provider.toUpperCase() }),
  captchaInvalid: () => body('CAPTCHA_INVALID', 'Invalid captcha answer'),

  accountExists: () =>
    body('ACCOUNT_EXISTS', 'An account with this email already exists. Sign in with your password, or with Google or GitHub if you signed up that way.'),
  signupCodeTooSoon: () => body('SIGNUP_CODE_TOO_SOON', 'Please wait before requesting a new code'),
  passwordTooWeak: (rule: PasswordRule) => body('PASSWORD_TOO_WEAK', PASSWORD_RULES[rule], passwordDetails(rule)),
  signupCodeExpired: () => body('SIGNUP_CODE_EXPIRED', 'Verification code expired or not found. Please sign up again.'),
  signupSessionExpired: () => body('SIGNUP_SESSION_EXPIRED', 'Signup session expired. Please sign up again.'),
  signupNotFound: () => body('SIGNUP_NOT_FOUND', 'No pending signup found. Please sign up again.'),
  signupReplaced: () =>
    body('SIGNUP_REQUEST_REPLACED', 'This code belongs to a different sign-up request for this address. Please sign up again.'),
  signupReloadRequired: () => body('SIGNUP_RELOAD_REQUIRED', 'This sign-up request was replaced. Reload the page and sign up again.'),

  resetLinkInvalid: () => body('RESET_LINK_INVALID', 'Invalid or expired reset link. Please request a new one.'),
  userAccountNotFound: () => body('USER_ACCOUNT_NOT_FOUND', 'User account not found.'),
  socialPasswordDisabled: (provider: string) =>
    body('SOCIAL_PASSWORD_DISABLED', `SOCIAL_PASSWORD_DISABLED:${provider.toUpperCase()}`, { provider: provider.toUpperCase() }),
  passwordChangeNotRequired: () => body('PASSWORD_CHANGE_NOT_REQUIRED', 'Forced password change is not required for this account'),

  cliSessionExpired: () => body('CLI_SESSION_EXPIRED', 'CLI session not found or expired'),
  unsubscribeLinkInvalid: () => body('UNSUBSCRIBE_LINK_INVALID', 'Invalid unsubscribe link'),
};

export const RATE_LIMITED = 'RATE_LIMITED';

/** A 429 with the one code of all rate limits. `retryAfterSeconds` (also sent as `Retry-After`) only when it is known. */
export function rateLimited(message: string, retryAfterSeconds?: number): HttpException {
  const known = typeof retryAfterSeconds === 'number' && retryAfterSeconds > 0;
  return new HttpException(
    { statusCode: HttpStatus.TOO_MANY_REQUESTS, error: 'Too Many Requests', ...body(RATE_LIMITED, message, known ? { retryAfterSeconds } : undefined) },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** What is left of a counter's window, or undefined when Redis does not say. */
export async function windowLeft(client: { ttl(key: string): Promise<number> }, key: string): Promise<number | undefined> {
  try {
    const ttl = Number(await client.ttl(key));
    return ttl > 0 ? ttl : undefined;
  } catch {
    return undefined;
  }
}
