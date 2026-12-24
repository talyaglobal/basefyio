import { createHmac } from 'crypto';

/**
 * The SMTP password Amazon SES expects for an IAM secret access key. SES does not take the secret key
 * itself: the password is derived from it for one region (Amazon SES Developer Guide, "Obtaining SES
 * SMTP credentials by converting existing AWS credentials"). A value that already is such a password
 * (33 bytes in base64, version 4 first) is used as it is.
 */
export function sesSmtpPassword(secret: string, region: string): string {
  const given = secret.trim();
  const raw = /^[A-Za-z0-9+/]{44}$/.test(given) ? Buffer.from(given, 'base64') : null;
  if (raw?.length === 33 && raw[0] === 4) return given;
  let signature = createHmac('sha256', `AWS4${given}`).update('11111111').digest();
  for (const part of [region, 'ses', 'aws4_request', 'SendRawEmail']) signature = createHmac('sha256', signature).update(part).digest();
  return Buffer.concat([Buffer.from([4]), signature]).toString('base64');
}
