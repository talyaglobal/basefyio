// Set a 32-byte key before importing (the module reads the env lazily + caches).
process.env.DB_CRED_ENC_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

import {
  encryptField,
  decryptField,
  isEncrypted,
  isEncryptionEnabled,
} from './field-crypto';

describe('field-crypto', () => {
  it('reports encryption enabled when a key is set', () => {
    expect(isEncryptionEnabled()).toBe(true);
  });

  it('round-trips a value (ciphertext hides plaintext)', () => {
    const enc = encryptField('s3cret-password') as string;
    expect(isEncrypted(enc)).toBe(true);
    expect(enc).not.toContain('s3cret-password');
    expect(decryptField(enc)).toBe('s3cret-password');
  });

  it('produces different ciphertext each time (random IV)', () => {
    expect(encryptField('same')).not.toBe(encryptField('same'));
  });

  it('does not double-encrypt an already-encrypted value', () => {
    const once = encryptField('x') as string;
    expect(encryptField(once)).toBe(once);
  });

  it('passes plaintext through on decrypt (not-yet-migrated values)', () => {
    expect(decryptField('plain-text')).toBe('plain-text');
  });

  it('handles null/empty without throwing', () => {
    expect(encryptField('')).toBe('');
    expect(encryptField(null)).toBeNull();
    expect(decryptField(undefined)).toBeUndefined();
  });
});

describe('field-crypto: required encryption (function secrets)', () => {
  // Imported lazily so the key handling above is not disturbed.
  const fc = require('./field-crypto') as typeof import('./field-crypto');
  const KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');

  afterEach(() => {
    process.env.DB_CRED_ENC_KEY = KEY;
    fc.resetFieldCryptoKeyCacheForTests();
  });

  it('encrypts even a value that starts with the ciphertext prefix', () => {
    const enc = fc.encryptRequired('enc:v1:abc');
    expect(enc).not.toBe('enc:v1:abc');
    expect(fc.decryptRequired(enc)).toBe('enc:v1:abc');
  });

  it('refuses to encrypt or decrypt without a key', () => {
    const enc = fc.encryptRequired('secret');
    delete process.env.DB_CRED_ENC_KEY;
    fc.resetFieldCryptoKeyCacheForTests();
    expect(() => fc.encryptRequired('secret')).toThrow(/DB_CRED_ENC_KEY/);
    expect(() => fc.decryptRequired(enc)).toThrow(/DB_CRED_ENC_KEY/);
    expect(fc.keyedDigest('ctx', 'secret')).toBeNull();
  });

  it('refuses to decrypt a value that is not ciphertext', () => {
    expect(() => fc.decryptRequired('plain')).toThrow(/not encrypted/);
  });

  it('keyed digest: stable per context and value, differs across contexts, not a plain hash', () => {
    const a = fc.keyedDigest('p1:A', 'v');
    expect(a).toBe(fc.keyedDigest('p1:A', 'v'));
    expect(a).not.toBe(fc.keyedDigest('p2:A', 'v'));
    expect(a).not.toBe(require('crypto').createHash('sha256').update('v').digest('hex'));
  });
});
