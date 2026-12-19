/**
 * One redaction for everything a migration writes down: warnings, log lines, activity entries and the job's
 * failure reason. A source's password or key can come back inside a driver's error text (a connection string
 * echoed by a client, a server quoting the login it refused), so text is scrubbed before it leaves the run.
 */

/**
 * Secrets shorter than this are not replaced everywhere (replacing "a" everywhere would garble the text, not
 * protect it): they are replaced only where a secret sits, the password of a URI (`scheme://user:<it>@`) and the
 * exact value of a known key (`password=<it>`, `"pwd": "<it>"`).
 */
const MIN_SECRET_LENGTH = 4;

export const REDACTED = '***';

const SECRET_KEYS = 'password|passwd|pwd|pass|secret|token|api[_-]?key|service[_-]?role[_-]?key|private[_-]?key|credentials?';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A short secret replaced only in the places a secret sits, never as a bare substring. */
function redactShort(text: string, secret: string): string {
  let out = text;
  for (const form of new Set([secret, encodeURIComponent(secret)])) {
    const f = escapeRegExp(form);
    out = out.replace(new RegExp(`(\\b[a-z][a-z0-9+.-]*://[^\\s:/@]*:)${f}(?=@)`, 'gi'), `$1${REDACTED}`);
    out = out.replace(new RegExp(`(\\b(?:${SECRET_KEYS})["']?\\s*[:=]\\s*["']?)${f}(?=$|["'\\s,;&})\\]])`, 'gi'), `$1${REDACTED}`);
  }
  return out;
}

/** `text` with every occurrence of each secret (and its URL-encoded form) replaced by `***`. */
export function redactSecrets(text: string, secrets: ReadonlyArray<string | null | undefined>): string {
  let out = String(text ?? '');
  const forms = new Set<string>();
  for (const s of secrets) {
    if (typeof s !== 'string' || !s) continue;
    if (s.length < MIN_SECRET_LENGTH) {
      out = redactShort(out, s);
      continue;
    }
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
