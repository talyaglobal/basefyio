/** Validation of the custom SMTP form in the project email settings (feedback #92). */
export type SmtpFields = { host: string; port: string; user: string; pass: string; hasSavedPass: boolean };
export type SmtpErrors = Partial<Record<'host' | 'port' | 'user' | 'pass', string>>;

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
export function senderEmailError(email: string): string | undefined {
  const v = email.trim();
  if (!v) return undefined;
  return isValidEmail(v) ? undefined : 'Enter a valid e-mail address, for example noreply@yourapp.com';
}

export function smtpFieldErrors(f: SmtpFields): SmtpErrors {
  const errors: SmtpErrors = {};
  const host = f.host.trim();
  if (!host) errors.host = 'Host is required';
  else if (!isValidHostname(host)) errors.host = 'Enter a valid host name, for example smtp.example.com';
  const port = f.port.trim();
  if (!port) errors.port = 'Port is required';
  else if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) errors.port = 'Port must be a number from 1 to 65535';
  if (!f.user.trim()) errors.user = 'Username is required';
  if (!f.pass && !f.hasSavedPass) errors.pass = 'Password is required';
  return errors;
}
