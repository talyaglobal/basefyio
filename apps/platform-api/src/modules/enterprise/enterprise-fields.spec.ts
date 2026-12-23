import { newInquiryReference, validateInquiry } from './enterprise-fields';

const ok = {
  name: '  Ana   Yılmaz ',
  email: ' Ana@Example.COM ',
  company: 'Acme Ltd',
  building: 'A logistics platform with\r\nrealtime tracking for 40 depots.',
};

describe('validateInquiry', () => {
  it('accepts the required fields alone, trims and lowercases', () => {
    const { value, errors } = validateInquiry(ok);
    expect(errors).toEqual({});
    expect(value).toMatchObject({
      name: 'Ana Yılmaz',
      email: 'ana@example.com',
      company: 'Acme Ltd',
      building: 'A logistics platform with\nrealtime tracking for 40 depots.',
      stack: null,
      projects: null,
      databaseSize: null,
      apiRequests: null,
      monthlyActiveUsers: null,
      startWhen: null,
      compliance: null,
    });
  });

  it('accepts every listed option', () => {
    const { value, errors } = validateInquiry({
      ...ok,
      stack: 'Postgres, Next.js',
      projects: '100+',
      databaseSize: '100gb-1tb',
      apiRequests: '10m-100m',
      monthlyActiveUsers: 'over-1m',
      startWhen: '1-3-months',
      compliance: 'EU data residency\nGDPR DPA',
    });
    expect(errors).toEqual({});
    expect(value).toMatchObject({ projects: '100+', databaseSize: '100gb-1tb', startWhen: '1-3-months', compliance: 'EU data residency\nGDPR DPA' });
  });

  it('names every missing required field at once', () => {
    const { errors } = validateInquiry({});
    expect(Object.keys(errors).sort()).toEqual(['building', 'company', 'email', 'name']);
  });

  it('refuses a bad e-mail address and one over 254 characters', () => {
    expect(validateInquiry({ ...ok, email: 'not-an-address' }).errors.email).toBeDefined();
    expect(validateInquiry({ ...ok, email: `${'a'.repeat(250)}@x.io` }).errors.email).toBeDefined();
  });

  it('refuses a value that is not one of the options', () => {
    const { errors } = validateInquiry({ ...ok, projects: '7', databaseSize: 'huge', startWhen: 'tomorrow' });
    expect(Object.keys(errors).sort()).toEqual(['databaseSize', 'projects', 'startWhen']);
    expect(validateInquiry({ ...ok, apiRequests: '__proto__' }).errors.apiRequests).toBeDefined();
    expect(validateInquiry({ ...ok, monthlyActiveUsers: 'constructor' }).errors.monthlyActiveUsers).toBeDefined();
  });

  it('enforces the length bounds', () => {
    expect(validateInquiry({ ...ok, name: 'A' }).errors.name).toBeDefined();
    expect(validateInquiry({ ...ok, name: 'A'.repeat(121) }).errors.name).toBeDefined();
    expect(validateInquiry({ ...ok, name: 'A'.repeat(120) }).errors.name).toBeUndefined();
    expect(validateInquiry({ ...ok, company: 'C'.repeat(161) }).errors.company).toBeDefined();
    expect(validateInquiry({ ...ok, building: 'too short' }).errors.building).toBeDefined();
    expect(validateInquiry({ ...ok, building: 'b'.repeat(4001) }).errors.building).toBeDefined();
    expect(validateInquiry({ ...ok, stack: 's'.repeat(1001) }).errors.stack).toBeDefined();
    expect(validateInquiry({ ...ok, compliance: 'c'.repeat(1001) }).errors.compliance).toBeDefined();
  });

  it('refuses values that are not text instead of coercing them', () => {
    const { errors } = validateInquiry({
      name: 12345,
      email: ['a@b.co'],
      company: { x: 1 },
      building: true,
      stack: 5,
      projects: ['1-5'],
    } as any);
    expect(Object.keys(errors).sort()).toEqual(['building', 'company', 'email', 'name', 'projects', 'stack']);
    expect(errors.name).toMatch(/as text/);
  });

  it('strips control characters; keeps line breaks only in paragraph fields', () => {
    const { value, errors } = validateInquiry({
      ...ok,
      name: 'Ana\u0000\nYılmaz‮',
      building: 'Line one\u0007 of the platform\nline two of it',
      stack: 'pg\u0000\nredis',
    });
    expect(errors).toEqual({});
    expect(value.name).toBe('Ana Yılmaz');
    expect(value.building).toBe('Line one of the platform\nline two of it');
    expect(value.stack).toBe('pg\nredis');
  });
});

describe('newInquiryReference', () => {
  it('is EQ- and 6 Crockford characters', () => {
    for (let i = 0; i < 50; i++) expect(newInquiryReference()).toMatch(/^EQ-[0-9A-HJKMNP-TV-Z]{6}$/);
  });
});

it('takes the language of the page, optionally, and refuses an unknown one', () => {
  expect(validateInquiry({ ...ok, locale: 'tr' })).toMatchObject({ errors: {}, value: { locale: 'tr' } });
  expect(validateInquiry(ok).value.locale).toBeNull();
  expect(validateInquiry({ ...ok, locale: 'xx' }).errors).toEqual({ locale: expect.any(String) });
  expect(validateInquiry({ ...ok, locale: 5 }).errors).toEqual({ locale: expect.any(String) });
});
