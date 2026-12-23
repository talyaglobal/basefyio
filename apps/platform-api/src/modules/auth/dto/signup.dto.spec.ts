import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SignupDto } from './signup.dto';

const base = { email: 'a@b.co', password: 'Passw0rd!x' };
const errorsFor = (body: object) => validate(plainToInstance(SignupDto, body));

describe('SignupDto terms acceptance', () => {
  it('accepts acceptedTerms: true', async () => {
    expect(await errorsFor({ ...base, acceptedTerms: true })).toHaveLength(0);
  });
  it.each([[{}], [{ acceptedTerms: false }], [{ acceptedTerms: 'true' }]])('rejects %j', async (extra) => {
    const errs = await errorsFor({ ...base, ...extra });
    expect(errs.map((e) => e.property)).toContain('acceptedTerms');
  });
});

describe('SignupDto marketing consent', () => {
  it('is optional', async () => {
    expect(await errorsFor({ ...base, acceptedTerms: true })).toHaveLength(0);
  });
  it.each([[true], [false]])('accepts marketingConsent: %s', async (marketingConsent) => {
    expect(await errorsFor({ ...base, acceptedTerms: true, marketingConsent })).toHaveLength(0);
  });
  it('rejects a non-boolean marketingConsent', async () => {
    const errs = await errorsFor({ ...base, acceptedTerms: true, marketingConsent: 'yes' });
    expect(errs.map((e) => e.property)).toContain('marketingConsent');
  });
});

describe('SignupDto names', () => {
  it.each(['firstName', 'lastName'])('%s has the limit of the profile page', async (field) => {
    expect(await errorsFor({ ...base, acceptedTerms: true, [field]: 'a'.repeat(100) })).toHaveLength(0);
    const errs = await errorsFor({ ...base, acceptedTerms: true, [field]: 'a'.repeat(101) });
    expect(errs.map((e) => e.property)).toEqual([field]);
  });
});
