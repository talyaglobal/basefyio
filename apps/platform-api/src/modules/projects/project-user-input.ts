import { BadRequestException } from '@nestjs/common';
import { isEmail } from 'class-validator';
import { coded } from '../../common/errors/coded';

/**
 * What the dashboard and the admin API accept for a project user (#18). The checks live
 * on the server, so a script gets the same answer as the form.
 */

/** E.164: a plus, a country code that does not start with 0, up to 15 digits in all. */
const E164 = /^\+[1-9]\d{6,14}$/;

export function assertEmail(value: unknown): string {
  const email = String(value ?? '').trim();
  if (!email) throw new BadRequestException(coded('EMAIL_REQUIRED', 'Email is required'));
  if (email.length > 320 || !isEmail(email, { require_tld: true })) {
    throw new BadRequestException(coded('PROJECT_USER_EMAIL_INVALID', 'Enter a valid e-mail address, for example name@example.com'));
  }
  return email;
}

/** `null` clears the number. An empty string does the same. */
export function normalisePhone(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  // People type spaces, dashes and brackets; the stored form is the bare E.164 number.
  const phone = raw.replace(/[\s().-]/g, '');
  if (!E164.test(phone)) {
    throw new BadRequestException(coded('PROJECT_USER_PHONE_INVALID', 'Enter the phone number in international format, for example +905551234567'));
  }
  return phone;
}

export function assertName(value: unknown, what: 'First name' | 'Last name'): string | undefined {
  if (value === undefined || value === null) return undefined;
  const name = String(value).trim();
  if (name.length > 100) throw new BadRequestException(coded('PROJECT_USER_FIELD_TOO_LONG', `${what} can be at most 100 characters`, { field: what === 'First name' ? 'first_name' : 'last_name' }));
  return name;
}

/** The project's own minimum, and a ceiling that keeps hashing cheap. */
export function assertPassword(value: unknown, minLength: number): string {
  const password = typeof value === 'string' ? value : '';
  if (password.length < minLength) {
    throw new BadRequestException(coded('PROJECT_USER_PASSWORD_SHORT', `Password must be at least ${minLength} characters`, { min: minLength }));
  }
  if (password.length > 128) throw new BadRequestException(coded('PROJECT_USER_PASSWORD_LONG', 'Password can be at most 128 characters'));
  return password;
}
