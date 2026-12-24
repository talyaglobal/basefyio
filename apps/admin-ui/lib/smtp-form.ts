import type { AppMessages } from '@/lib/i18n/messages';

/** Validation of the custom SMTP form in the project email settings (feedback #92). */
export type SmtpFields = { host: string; port: string; user: string; pass: string; hasSavedPass: boolean };
/** A message of `projectAuth.email.error`. */
export type SmtpErrorKey = keyof AppMessages['projectAuth']['email']['error'];
export type SmtpErrors = Partial<Record<'host' | 'port' | 'user' | 'pass', SmtpErrorKey>>;

/** RFC 1123 host name: dot-separated labels of letters, digits and hyphens (1-63 chars, no hyphen at either end), 253 chars at most. */
export function isValidHostname(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  return host.split('.').every((label) => /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

/** A plain `local@domain.tld` address; the domain must be a valid host name with at least one dot. */
export function isValidEmail(email: string): boolean {
  const at = email.lastIndexOf('@');
  if (at < 1 || email.length > 254) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || /[\s@,;<>()[\]\\"]/.test(local)) return false;
  return domain.includes('.') && isValidHostname(domain);
}

/** Message for the sender address field; empty is allowed (the provider default applies). */
export function senderEmailError(email: string): SmtpErrorKey | undefined {
  const v = email.trim();
  if (!v) return undefined;
  return isValidEmail(v) ? undefined : 'senderInvalid';
}

export function smtpFieldErrors(f: SmtpFields): SmtpErrors {
  const errors: SmtpErrors = {};
  const host = f.host.trim();
  if (!host) errors.host = 'hostRequired';
  else if (!isValidHostname(host)) errors.host = 'hostInvalid';
  const port = f.port.trim();
  if (!port) errors.port = 'portRequired';
  else if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) errors.port = 'portInvalid';
  if (!f.user.trim()) errors.user = 'userRequired';
  if (!f.pass && !f.hasSavedPass) errors.pass = 'passRequired';
  return errors;
}
