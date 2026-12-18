/**
 * One redaction for everything a migration writes down: warnings, log lines, activity entries and the job's
 * failure reason. A source's password or key can come back inside a driver's error text (a connection string
 * echoed by a client, a server quoting the login it refused), so text is scrubbed before it leaves the run.
 */

/** Secrets shorter than this are not substituted: replacing "a" everywhere would garble the text, not protect it. */
const MIN_SECRET_LENGTH = 4;

export const REDACTED = '***';

/** `text` with every occurrence of each secret (and its URL-encoded form) replaced by `***`. */
export function redactSecrets(text: string, secrets: ReadonlyArray<string | null | undefined>): string {
  let out = String(text ?? '');
  const forms = new Set<string>();
  for (const s of secrets) {
    if (typeof s !== 'string' || s.length < MIN_SECRET_LENGTH) continue;
    forms.add(s);
    const encoded = encodeURIComponent(s);
    if (encoded !== s) forms.add(encoded);
  }
  // Longest first, so a secret that contains another is replaced whole.
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    out = out.split(form).join(REDACTED);
  }
  return out;
}

/** A redactor bound to one run's secrets. */
export function redactorFor(...secrets: Array<string | null | undefined>): (text: string) => string {
  return (text: string) => redactSecrets(text, secrets);
}
