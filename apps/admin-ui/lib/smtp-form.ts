/** Validation of the custom SMTP form in the project email settings (feedback #92). */
export type SmtpFields = { host: string; port: string; user: string; pass: string; hasSavedPass: boolean };
export type SmtpErrors = Partial<Record<'host' | 'port' | 'user' | 'pass', string>>;

export function smtpFieldErrors(f: SmtpFields): SmtpErrors {
  const errors: SmtpErrors = {};
  if (!f.host.trim()) errors.host = 'Host is required';
  const port = f.port.trim();
  if (!port) errors.port = 'Port is required';
  else if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) errors.port = 'Port must be a number from 1 to 65535';
  if (!f.user.trim()) errors.user = 'Username is required';
  if (!f.pass && !f.hasSavedPass) errors.pass = 'Password is required';
  return errors;
}
