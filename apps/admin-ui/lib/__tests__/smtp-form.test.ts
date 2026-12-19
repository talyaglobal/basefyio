import { describe, expect, it } from 'vitest';
import { smtpFieldErrors } from '../smtp-form';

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
