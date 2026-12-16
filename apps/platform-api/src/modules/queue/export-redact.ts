/**
 * An export (project.json) is downloadable by any team member who can start it, so it must never carry a stored
 * secret: not the project's own credentials (dropped by name in export.processor.ts), and not the secrets kept in
 * related rows (mail provider keys, SMTP password, OAuth client secrets, embedding provider key). Matching by name
 * pattern instead of a list means a secret column added later is redacted too.
 */
const SECRET_NAME = /(secret|pass(word|wd)?$|passphrase|api_?key|access_?key|private_?key|token|credential|signing_?key|client_?secret)/i;

export const REDACTED_VALUE = null;

/** Names that look like secrets but are not (public identifiers). */
const NOT_SECRET = new Set(['tokenExpirySeconds', 'googleClientId', 'githubClientId', 'sesRegion', 'minPasswordLength']);

export function redactSecrets<T>(value: T, path: string[] = [], found: string[] = []): { value: T; redacted: string[] } {
  const walk = (v: unknown, p: string[]): unknown => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...p, String(i)]));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (!NOT_SECRET.has(k) && SECRET_NAME.test(k) && x !== null && x !== undefined && x !== '') {
          out[k] = REDACTED_VALUE;
          found.push([...p, k].join('.'));
        } else {
          out[k] = walk(x, [...p, k]);
        }
      }
      return out;
    }
    return v;
  };
  return { value: walk(value, path) as T, redacted: found };
}
