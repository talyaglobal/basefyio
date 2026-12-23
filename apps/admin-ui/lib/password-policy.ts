import type { AppMessages } from '@/lib/i18n/messages';

/** A rule the password breaks, as a message of `auth.resetPassword.error`. */
export type PasswordProblem = Extract<
  keyof AppMessages['auth']['resetPassword']['error'],
  'length' | 'uppercase' | 'lowercase' | 'number' | 'punctuation'
>;

/** Matches platform-api `ResetPasswordDto` + `AuthService.ensureStrongPassword`. */
export function validatePlatformPassword(password: string): PasswordProblem | null {
  if (password.length < 8) return 'length';
  if (!/[A-Z]/.test(password)) return 'uppercase';
  if (!/[a-z]/.test(password)) return 'lowercase';
  if (!/[0-9]/.test(password)) return 'number';
  if (!/[!-/:-@[-`{-~]/.test(password)) return 'punctuation';
  return null;
}
