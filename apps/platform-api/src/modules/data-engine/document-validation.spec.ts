import { BadRequestException, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { enforcesRules, RULES_ENFORCED_FROM, validateDocument } from './document-validation';

const fields = [
  { name: 'firstName', kind: 'scalar', type: 'text', required: true },
  { name: 'age', kind: 'scalar', type: 'number' },
  { name: 'tags', kind: 'array' },
  { name: 'address', kind: 'object', children: [{ name: 'city', kind: 'scalar', type: 'text', required: true }] },
];

describe('validateDocument', () => {
  it('accepts a valid document', () => {
    expect(() => validateDocument({ firstName: 'X', age: 3, tags: [], address: { city: 'a' } }, fields)).not.toThrow();
  });
  it('rejects missing required, wrong types, arrays, empty body', () => {
    expect(() => validateDocument({}, fields)).toThrow(BadRequestException);
    expect(() => validateDocument({ firstName: 'X', address: { city: 'a' }, age: 'otuz' }, fields)).toThrow(BadRequestException);
    expect(() => validateDocument({ firstName: 'X', address: { city: 'a' }, tags: 'no' }, fields)).toThrow(BadRequestException);
    expect(() => validateDocument([{ a: 1 }], fields)).toThrow(BadRequestException);
    expect(() => validateDocument({ firstName: 'X' }, fields)).toThrow(/address.city/);
  });
  it('partial updates skip required checks', () => {
    expect(() => validateDocument({ age: 4 }, fields, { partial: true })).not.toThrow();
    expect(() => validateDocument({ age: 'x' }, fields, { partial: true })).toThrow(BadRequestException);
  });
  it('enforces size, array and depth limits', () => {
    expect(() => validateDocument({ big: 'x'.repeat(1.2 * 1024 * 1024) }, [])).toThrow(PayloadTooLargeException);
    expect(() => validateDocument({ a: new Array(1001).fill(1) }, [])).toThrow(BadRequestException);
    let deep: any = 1;
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(() => validateDocument(deep, [])).toThrow(BadRequestException);
  });
});

describe('validation rules (#447)', () => {
  const fields = [
    { name: 'title', kind: 'scalar', type: 'text', validationRules: [{ type: 'maxLength', config: { value: 5 } }] },
    { name: 'age', kind: 'scalar', type: 'number', validationRules: [{ type: 'minValue', config: { value: 18 } }] },
    { name: 'code', kind: 'scalar', type: 'text', validationRules: [{ type: 'regex', config: { pattern: '^[A-Z]+$' }, errorMessage: 'Capitals only' }] },
    { name: 'mail', kind: 'scalar', type: 'email', validationRules: [{ type: 'email', config: {} }, { type: 'required', config: {} }] },
  ];

  it('refuses values the rules forbid when the entity enforces them', () => {
    let err: any;
    try {
      validateDocument({ title: 'twelve chars', age: 3, code: 'ab' }, fields, { enforceRules: true });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BadRequestException);
    const errors: string[] = err.getResponse().errors;
    expect(errors).toEqual(
      expect.arrayContaining([
        '"title" must be at most 5 characters',
        '"age" must be at least 18',
        '"code": Capitals only',
        '"mail" is required',
      ]),
    );
    // The same rules as codes, for a page that says them in the reader's language.
    expect(err.getResponse().details).toEqual({
      reason: errors.join('; '),
      fields: expect.arrayContaining([
        { field: 'title', code: 'FIELD_TOO_LONG', params: { max: 5 } },
        { field: 'age', code: 'FIELD_TOO_SMALL', params: { min: 18 } },
        { field: 'code', code: 'FIELD_RULE', params: { message: 'Capitals only' } },
        { field: 'mail', code: 'FIELD_REQUIRED' },
      ]),
    });
    expect(err.getResponse().details.fields).toHaveLength(errors.length);
  });

  it('accepts values within the rules, and a PATCH checks only what it sends', () => {
    expect(() => validateDocument({ title: 'short', age: 20, code: 'AB', mail: 'a@b.co' }, fields, { enforceRules: true })).not.toThrow();
    expect(() => validateDocument({ title: 'ok' }, fields, { partial: true, enforceRules: true })).not.toThrow();
    expect(() => validateDocument({ title: 'too long' }, fields, { partial: true, enforceRules: true })).toThrow(BadRequestException);
  });

  it('leaves rules unapplied on entities created before enforcement began', () => {
    expect(() => validateDocument({ title: 'twelve chars', mail: 'x' }, fields)).not.toThrow();
    expect(enforcesRules({ createdAt: new Date(RULES_ENFORCED_FROM.getTime() - 1) })).toBe(false);
    expect(enforcesRules({ createdAt: RULES_ENFORCED_FROM })).toBe(true);
    expect(enforcesRules(null)).toBe(false);
  });
});

describe('system fields in client documents (AZ-14)', () => {
  it('drops the envelope fields a read returns, so a read document can be written back', () => {
    const doc = validateDocument(
      { _id: 'x', _version: 3, _projectId: 'other', _status: 'deleted', _deletedAt: '2026-01-01', _lastEventId: 'e', title: 'a' },
      [],
    );
    expect(doc).toEqual({ title: 'a' });
  });
  it('refuses any other top-level "_" key with 422 and names it', () => {
    for (const body of [{ title: 'a', _deleted: true }, { _secret: 's' }, { title: 'a', _custom: 1 }]) {
      const err: any = (() => {
        try {
          validateDocument(body, []);
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(err.message).toContain(Object.keys(body).find((k) => k.startsWith('_')));
    }
    expect(() => validateDocument({ _deleted: true }, [], { partial: true })).toThrow(UnprocessableEntityException);
  });
  it('keeps nested "_" keys, which are user data', () => {
    expect(validateDocument({ meta: { _tag: 1 } }, [])).toEqual({ meta: { _tag: 1 } });
  });
});
