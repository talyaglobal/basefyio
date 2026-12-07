import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto';

/**
 * Transparent field-level encryption for credentials stored at rest (e.g. a
 * project's database password). Ciphertext is tagged with an `enc:v1:` prefix so
 * plaintext (not-yet-migrated) values pass through untouched — making the
 * rollout safe and reversible. AES-256-GCM (authenticated).
 *
 * The key comes from DB_CRED_ENC_KEY (base64- or hex-encoded 32 bytes). If it is
 * absent the helpers are a no-op: nothing is ever encrypted, so existing
 * plaintext keeps working. Encryption only activates once a key is configured.
 */

const PREFIX = 'enc:v1:';

let cachedKey: Buffer | null | undefined;

function getKey(): Buffer | null {
  if (cachedKey !== undefined) return cachedKey;
  const raw = process.env.DB_CRED_ENC_KEY?.trim();
  if (!raw) {
    cachedKey = null;
    return cachedKey;
  }
  let key: Buffer | null = null;
  try {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      key = Buffer.from(raw, 'hex');
    } else {
      const b = Buffer.from(raw, 'base64');
      if (b.length === 32) key = b;
    }
  } catch {
    key = null;
  }
  cachedKey = key && key.length === 32 ? key : null;
  return cachedKey;
}

export function isEncryptionEnabled(): boolean {
  return getKey() !== null;
}

export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/** Encrypt a plaintext value. No-op if no key, empty, or already encrypted. */
export function encryptField(value: string | null | undefined): string | null | undefined {
  if (value == null || value === '') return value;
  if (isEncrypted(value)) return value;
  const key = getKey();
  if (!key) {
    // Returning the plaintext here meant a project database password was
    // written to the table in clear with nothing to show for it: the column
    // looked the same, no log, no error, and the next reader assumed the
    // encryption named in the schema comment had happened. Refusing to write
    // is the smaller harm, and the message says exactly what to set.
    throw new Error(
      'DB_CRED_ENC_KEY is not set, so this credential cannot be encrypted at rest. ' +
        'Set it to 32 random bytes as base64 or 64 hex characters before storing project credentials.',
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64');
}

/** Decrypt a value. Returns plaintext as-is (not `enc:v1:` prefixed). */
export function decryptField(value: string | null | undefined): string | null | undefined {
  if (value == null || !isEncrypted(value)) return value;
  const key = getKey();
  // Reading stays tolerant on purpose: a missing key must not turn every
  // existing row into an exception. The write path above is where the
  // damage would be done, so that is where it refuses.
  if (!key) return value;
  const buf = Buffer.from(value.slice(PREFIX.length), 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/**
 * Encrypt any string, even one that already looks like ciphertext, and refuse
 * without a key. For values a customer chooses (function secrets): a value that
 * happens to start with `enc:v1:` must not be stored as it is.
 */
export function encryptRequired(value: string): string {
  const key = getKey();
  if (!key) {
    throw new Error(
      'DB_CRED_ENC_KEY is not set, so this secret cannot be encrypted at rest. ' +
        'Set it to 32 random bytes as base64 or 64 hex characters before storing secrets.',
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ct]).toString('base64');
}

/** Decrypt a value written by encryptRequired; throws without a key or on anything else. */
export function decryptRequired(value: string): string {
  const key = getKey();
  if (!key) throw new Error('DB_CRED_ENC_KEY is not set, so this secret cannot be decrypted.');
  if (!isEncrypted(value)) throw new Error('The stored secret is not encrypted.');
  const out = decryptField(value);
  return out as string;
}

/**
 * A keyed digest of a secret (HMAC-SHA256 under a key derived from DB_CRED_ENC_KEY), so a listing can
 * show that a value changed without offering a plain hash to guess short values against. Null without a key.
 */
export function keyedDigest(context: string, value: string): string | null {
  const key = getKey();
  if (!key) return null;
  const derived = createHmac('sha256', key).update('basefyio:secret-digest:v1').digest();
  return createHmac('sha256', derived).update(context).update('\0').update(value).digest('hex');
}

/** Test hook: forget the cached key so a spec can change DB_CRED_ENC_KEY. */
export function resetFieldCryptoKeyCacheForTests(): void {
  cachedKey = undefined;
}
