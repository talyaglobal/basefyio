import type { AppMessages } from '@/lib/i18n/messages';

/** A rule the password breaks, as a message of `auth.resetPassword.error`. */
export type PasswordProblem = Extract<
  keyof AppMessages['auth']['resetPassword']['error'],
  'length' | 'uppercase' | 'lowercase' | 'number' | 'punctuation'
>;

/** Counts like the API's validator: an emoji or another surrogate pair is one character, a variation selector none. */
function lengthOf(password: string): number {
  const pairs = password.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0;
  const selectors = password.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g)?.length ?? 0;
  return password.length - pairs - selectors;
}

/**
 * The first rule of the API the password breaks, or null. The same rules as `SignupDto`,
 * `ResetPasswordDto` and `ChangePasswordDto` in platform-api; letters, digits and punctuation are
 * ASCII only there. A test compares them.
 */
export function validatePlatformPassword(password: string): PasswordProblem | null {
  if (lengthOf(password) < 8) return 'length';
  if (!/[A-Z]/.test(password)) return 'uppercase';
  if (!/[a-z]/.test(password)) return 'lowercase';
  if (!/[0-9]/.test(password)) return 'number';
  if (!/[!-/:-@[-`{-~]/.test(password)) return 'punctuation';
  return null;
}
