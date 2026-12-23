import { describe, expect, it } from 'vitest';
import { isValidEmail, isValidHostname, senderEmailError, smtpFieldErrors } from '../smtp-form';

const ok = { host: 'smtp.example.com', port: '587', user: 'me', pass: 'secret', hasSavedPass: false };

describe('smtpFieldErrors (feedback #92)', () => {
  it('has no errors for a complete form, or a saved password left blank', () => {
    expect(smtpFieldErrors(ok)).toEqual({});
    expect(smtpFieldErrors({ ...ok, pass: '', hasSavedPass: true })).toEqual({});
  });

  it('names each missing field', () => {
    expect(smtpFieldErrors({ host: ' ', port: '', user: '', pass: '', hasSavedPass: false })).toEqual({
      host: 'Host is required',
      port: 'Port is required',
      user: 'Username is required',
      pass: 'Password is required',
    });
  });

  it('rejects a port that is not 1-65535', () => {
    expect(smtpFieldErrors({ ...ok, port: 'abc' }).port).toBeDefined();
    expect(smtpFieldErrors({ ...ok, port: '0' }).port).toBeDefined();
    expect(smtpFieldErrors({ ...ok, port: '70000' }).port).toBeDefined();
    expect(smtpFieldErrors({ ...ok, port: '465' }).port).toBeUndefined();
  });
});

describe('host and sender address format (feedback #600)', () => {
  it('accepts RFC 1123 host names and IPv4 addresses', () => {
    for (const h of ['smtp.example.com', 'localhost', 'mail-1.example.co.uk', '10.0.0.5']) expect(isValidHostname(h)).toBe(true);
  });

  it('rejects hosts with spaces, symbols or bad labels', () => {
    for (const h of ['not a host!', '-bad.example.com', 'bad-.example.com', 'a..b', 'smtp.example.com:587', 'x'.repeat(64) + '.com']) {
      expect(isValidHostname(h)).toBe(false);
    }
    expect(smtpFieldErrors({ ...ok, host: 'not a host!' }).host).toBeDefined();
  });

  it('checks the sender e-mail only when one is entered', () => {
    expect(senderEmailError('')).toBeUndefined();
    expect(senderEmailError('noreply@yourapp.com')).toBeUndefined();
    expect(senderEmailError('not-an-email')).toBeDefined();
    expect(senderEmailError('a@b')).toBeDefined();
    expect(isValidEmail('me@@example.com')).toBe(false);
    expect(isValidEmail('me @example.com')).toBe(false);
  });
});
