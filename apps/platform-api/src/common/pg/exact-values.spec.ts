import { exactValueTypes, wantsExactValues } from './exact-values';

const read = (oid: number, v: string) => (exactValueTypes.getTypeParser(oid, 'text') as (s: string) => unknown)(v);
/** What the browser receives. */
const sent = (oid: number, v: string) => JSON.parse(JSON.stringify({ v: read(oid, v) })).v;

describe('exact result values', () => {
  it('is asked for with the header only', () => {
    expect(wantsExactValues({ 'x-basefyio-values': 'exact' })).toBe(true);
    expect(wantsExactValues({ 'x-basefyio-values': '1' })).toBe(false);
    expect(wantsExactValues({})).toBe(false);
    expect(wantsExactValues(undefined)).toBe(false);
  });

  it('keeps microseconds and the usual ISO form', () => {
    expect(sent(1184, '2024-03-31 02:30:00.123456+00')).toBe('2024-03-31T02:30:00.123456Z');
    expect(sent(1184, '2024-03-31 05:30:00.1234+03')).toBe('2024-03-31T02:30:00.1234Z');
    expect(sent(1184, '2024-03-31 02:30:00+00')).toBe('2024-03-31T02:30:00.000Z');
    expect(sent(1184, '2024-03-31 02:30:00.5+00')).toBe('2024-03-31T02:30:00.500Z');
  });

  it('reads a timestamp without a zone the same in every server zone', () => {
    expect(sent(1114, '2024-01-01 10:00:00.654321')).toBe('2024-01-01T10:00:00.654321Z');
    expect(sent(1114, '2024-01-01 10:00:00')).toBe('2024-01-01T10:00:00.000Z');
  });

  it('shows infinity, NaN and years before Christ instead of null', () => {
    expect(sent(1184, 'infinity')).toBe('infinity');
    expect(sent(1114, '-infinity')).toBe('-infinity');
    expect(sent(1114, '0044-03-15 10:00:00 BC')).toBe('0044-03-15 10:00:00 BC');
    expect(sent(701, 'NaN')).toBe('NaN');
    expect(sent(701, '-Infinity')).toBe('-Infinity');
    expect(sent(701, '0.1')).toBe(0.1);
  });

  it('sends a date, an interval, a point and bytes as Postgres writes them', () => {
    expect(sent(1082, '2024-02-29')).toBe('2024-02-29');
    expect(sent(1186, '1 day 02:03:04')).toBe('1 day 02:03:04');
    expect(sent(600, '(1,2)')).toBe('(1,2)');
    expect(sent(17, '\\xdeadbeef')).toBe('\\xdeadbeef');
  });

  it('parses json, unless that would change a number in it', () => {
    expect(sent(3802, '{"a": 1.10, "b": [1e3, 0.1, -2]}')).toEqual({ a: 1.1, b: [1000, 0.1, -2] });
    expect(sent(3802, '{"id": "9007199254740993"}')).toEqual({ id: '9007199254740993' });
    expect(sent(3802, '{"id": 9007199254740992}')).toEqual({ id: 9007199254740992 });
    expect(sent(3802, '{"t": "he said \\"12345678901234567890\\"", "n": 1}')).toEqual({ t: 'he said "12345678901234567890"', n: 1 });
    for (const lossy of ['{"id": 9007199254740993}', '[12345678901234567890.5]', '1e400', '{"x":0.12345678901234567891}']) {
      expect(sent(114, lossy)).toBe(lossy);
    }
    expect(sent(3802, 'null')).toBeNull();
    expect(sent(3802, '1000000000000000000000')).toBe(1e21);
  });

  it('treats arrays like their elements', () => {
    expect(sent(1185, '{"2024-03-31 02:30:00.123456+00",NULL,infinity}')).toEqual(['2024-03-31T02:30:00.123456Z', null, 'infinity']);
    expect(sent(1022, '{0.5,NaN}')).toEqual([0.5, 'NaN']);
    expect(sent(3807, '{"{\\"id\\": 9007199254740993}","{\\"a\\": 1}"}')).toEqual(['{"id": 9007199254740993}', { a: 1 }]);
    expect(sent(1182, '{{2024-01-01,2024-01-02}}')).toEqual([['2024-01-01', '2024-01-02']]);
  });

  it('leaves every other type to the driver', () => {
    expect(sent(20, '9007199254740993')).toBe('9007199254740993');
    expect(sent(1700, '12.50')).toBe('12.50');
    expect(sent(16, 't')).toBe(true);
    expect(sent(23, '5')).toBe(5);
  });
});
