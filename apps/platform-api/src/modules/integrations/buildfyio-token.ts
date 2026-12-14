import { BadRequestException, Logger } from '@nestjs/common';
import { decryptField, encryptField, isEncrypted } from '../../common/crypto/field-crypto';

/**
 * Buildfyio API tokens are stored encrypted (field-crypto, `enc:v1:`) on a project
 * (`projects.buildfyio_token`) or on a team (`teams.buildfyio_token`), and never returned
 * to the browser. Both places use these two helpers.
 */

/** Encrypts a token for storage; refuses when the server has no encryption key. */
export function sealBuildfyioToken(token: string): string {
  try {
    return encryptField(token) as string;
  } catch {
    throw new BadRequestException(
      'Buildfyio tokens cannot be stored on this server: credential encryption is not configured (DB_CRED_ENC_KEY).',
    );
  }
}

/** The plaintext token of a stored value, or null when there is none or it cannot be decrypted. */
export function openBuildfyioToken(raw: string | null | undefined, logger?: Logger): string | null {
  if (!raw) return null;
  try {
    const plain = decryptField(raw);
    // Without the key decryptField hands the ciphertext back; never send that as a token.
    return plain && !isEncrypted(plain) ? plain : null;
  } catch {
    logger?.warn('Stored Buildfyio token could not be decrypted');
    return null;
  }
}
