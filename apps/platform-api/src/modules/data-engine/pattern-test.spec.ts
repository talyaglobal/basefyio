import { BadRequestException } from '@nestjs/common';
import { validateDocument } from './document-validation';
import { PatternTimeoutError, testPattern } from './pattern-test';

const field = (type: string, config: Record<string, unknown> = {}) => [
  { name: 'code', kind: 'scalar', type: 'text', validationRules: [{ type, config }] },
];
const write = (fields: unknown, value: string) => validateDocument({ code: value }, fields, { enforceRules: true });

describe('project patterns run under a time limit', () => {
  it('matches like an ordinary expression, and an invalid one is null', () => {
    expect(testPattern('^[A-Z]{2}\\d+$', 'TR34')).toBe(true);
    expect(testPattern('^[A-Z]{2}\\d+$', 'tr34')).toBe(false);
    expect(testPattern('^\\p{L}+$', 'İğde')).toBe(true);
    expect(testPattern('(', 'x')).toBeNull();
  });

  it('stops a pattern that needs exponential time', () => {
    const started = Date.now();
    expect(() => testPattern('^(a+)+$', `${'a'.repeat(60)}!`)).toThrow(PatternTimeoutError);
    expect(Date.now() - started).toBeLessThan(5_000);
    // and the next check is not affected
    expect(testPattern('^a$', 'a')).toBe(true);
  });

  it('a slow pattern is a 400 that names the field', () => {
    expect(() => write(field('regex', { pattern: '^(a+)+$' }), `${'a'.repeat(60)}!`)).toThrow(/pattern of "code" took too long/);
    expect(() => write(field('phone', { pattern: '^(1+)+$' }), `${'1'.repeat(60)}!`)).toThrow(BadRequestException);
  });

  it('regex, phone and email rules answer as before', () => {
    expect(write(field('regex', { pattern: '^x' }), 'xy')).toEqual({ code: 'xy' });
    expect(() => write(field('regex', { pattern: '^x' }), 'y')).toThrow(/does not match/);
    expect(write(field('phone'), '+90 (212) 000')).toEqual({ code: '+90 (212) 000' });
    expect(() => write(field('phone'), 'abc')).toThrow(/phone number/);
    expect(() => write(field('phone', { pattern: '^5\\d+$' }), '+90')).toThrow(/phone number/);
    expect(write(field('email'), 'a@b.co')).toEqual({ code: 'a@b.co' });
    const started = Date.now();
    expect(() => write(field('email'), `a@${'.'.repeat(200_000)} `)).toThrow(/email address/);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
