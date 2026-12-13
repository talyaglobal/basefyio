import { types as pgTypes } from 'pg';
import { bigintAsNumber } from '../public-api.service';
import {
  formatNumeric,
  formatTimestamp,
  formatTimestamptz,
  postgrestTypeParsers,
  postgrestTypesEnabled,
} from './value-format';

const parse = (oid: number, v: string) => (postgrestTypeParsers.getTypeParser(oid, 'text') as (s: string) => unknown)(v);

/** #442: PostgREST value formats, behind a per-project switch that is off by default. */
describe('PostgREST value formats', () => {
  it('numeric is a JSON number while a double holds it exactly', () => {
    expect(formatNumeric('12.50')).toBe(12.5);
    expect(formatNumeric('-0.001')).toBe(-0.001);
    expect(formatNumeric('100')).toBe(100);
    expect(formatNumeric('123456789012345')).toBe(123456789012345);
    expect(formatNumeric('1234567890.123456789')).toBe('1234567890.123456789');
    expect(formatNumeric('NaN')).toBe('NaN');
    expect(formatNumeric('Infinity')).toBe('Infinity');
  });

  it('dates and timestamps are the text Postgres writes in JSON', () => {
    expect(parse(1082, '2026-12-13')).toBe('2026-12-13');
    expect(formatTimestamp('2026-12-13 10:00:00.123456')).toBe('2026-12-13T10:00:00.123456');
    expect(formatTimestamptz('2026-12-13 10:00:00+00')).toBe('2026-12-13T10:00:00+00:00');
    expect(formatTimestamptz('2026-12-13 10:00:00+05:30')).toBe('2026-12-13T10:00:00+05:30');
    expect(formatTimestamptz('infinity')).toBe('infinity');
  });

  it('arrays follow the same rules, nulls kept', () => {
    expect(parse(1231, '{1.50,NULL,2}')).toEqual([1.5, null, 2]);
    expect(parse(1182, '{2026-12-13,2026-12-14}')).toEqual(['2026-12-13', '2026-12-14']);
    expect(parse(1185, '{"2026-12-13 10:00:00+00"}')).toEqual(['2026-12-13T10:00:00+00:00']);
  });

  it('bigint and every other type keep what the default output gives', () => {
    expect(parse(20, '42')).toBe(42);
    expect(parse(20, '9007199254740993')).toBe('9007199254740993');
    expect(postgrestTypeParsers.getTypeParser(16, 'text')).toBe(pgTypes.getTypeParser(16, 'text'));
    expect(postgrestTypeParsers.getTypeParser(3802, 'text')).toBe(pgTypes.getTypeParser(3802, 'text'));
  });

  it('the default output is unchanged: a date is still a Date and numeric a string', () => {
    const date = (bigintAsNumber.getTypeParser(1082, 'text') as (s: string) => unknown)('2026-12-13');
    expect(date).toBeInstanceOf(Date);
    expect((bigintAsNumber.getTypeParser(1700, 'text') as (s: string) => unknown)('12.50')).toBe('12.50');
  });

  it('is on only when the project stored true', () => {
    expect(postgrestTypesEnabled(null)).toBe(false);
    expect(postgrestTypesEnabled({})).toBe(false);
    expect(postgrestTypesEnabled({ restPostgrestTypes: 'true' })).toBe(false);
    expect(postgrestTypesEnabled({ restPostgrestTypes: true })).toBe(true);
  });
});
