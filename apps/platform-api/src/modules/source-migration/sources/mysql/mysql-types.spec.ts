import { copyEscape, copyLine, copyValue, isBooleanCandidate, mapColumn, MysqlValueError, parseEnumValues, MYSQL_TYPE_MAP, type MysqlColumn } from './mysql-types';

function col(columnType: string, over: Partial<MysqlColumn> = {}): MysqlColumn {
  const dataType = columnType.replace(/\(.*$/, '').replace(/\s+unsigned$/, '').trim();
  return {
    name: 'c', position: 1, dataType, columnType, nullable: true, default: null, extra: '',
    charLength: null, precision: null, scale: null, datetimePrecision: null, collation: null, ...over,
  };
}

describe('MySQL type mapping (every row of the table, explicitly)', () => {
  it.each<[string, Partial<MysqlColumn>, string]>([
    ['tinyint', {}, 'smallint'],
    ['tinyint unsigned', {}, 'smallint'],
    ['tinyint(1)', {}, 'smallint'],
    ['smallint', {}, 'smallint'],
    ['smallint unsigned', {}, 'integer'],
    ['mediumint', {}, 'integer'],
    ['mediumint unsigned', {}, 'integer'],
    ['int', {}, 'integer'],
    ['int unsigned', {}, 'bigint'],
    ['bigint', {}, 'bigint'],
    ['bigint unsigned', {}, 'numeric(20,0)'],
    ['bigint unsigned', { extra: 'auto_increment' }, 'bigint'],
    ['decimal(12,4)', { dataType: 'decimal', precision: 12, scale: 4 }, 'numeric(12,4)'],
    ['decimal(65,30) unsigned', { dataType: 'decimal', precision: 65, scale: 30 }, 'numeric(65,30)'],
    ['float', {}, 'real'],
    ['double', {}, 'double precision'],
    ['bit(1)', { dataType: 'bit', precision: 1 }, 'boolean'],
    ['bit(12)', { dataType: 'bit', precision: 12 }, 'bit(12)'],
    ['char(3)', { dataType: 'char', charLength: 3 }, 'char(3)'],
    ['varchar(191)', { dataType: 'varchar', charLength: 191 }, 'varchar(191)'],
    ['tinytext', {}, 'text'],
    ['text', {}, 'text'],
    ['mediumtext', {}, 'text'],
    ['longtext', {}, 'text'],
    ['binary(16)', { dataType: 'binary' }, 'bytea'],
    ['varbinary(255)', { dataType: 'varbinary' }, 'bytea'],
    ['tinyblob', {}, 'bytea'],
    ['blob', {}, 'bytea'],
    ['mediumblob', {}, 'bytea'],
    ['longblob', {}, 'bytea'],
    ['date', {}, 'date'],
    ['datetime', { datetimePrecision: 0 }, 'timestamp(0)'],
    ['datetime(6)', { dataType: 'datetime', datetimePrecision: 6 }, 'timestamp(6)'],
    ['timestamp(3)', { dataType: 'timestamp', datetimePrecision: 3 }, 'timestamptz(3)'],
    ['time', {}, 'interval'],
    ['year', {}, 'smallint'],
    ['json', {}, 'jsonb'],
    ["enum('a','b')", { dataType: 'enum' }, 'text'],
    ["set('x','y')", { dataType: 'set' }, 'text[]'],
    ['geometry', {}, 'text'],
    ['point', {}, 'text'],
    ['uuid', {}, 'uuid'],
    ['inet6', {}, 'inet'],
    ['vector(3)', { dataType: 'vector' }, 'text'],
  ])('%s %j -> %s', (columnType, over, pg) => {
    expect(mapColumn(col(columnType, over)).pgType).toBe(pg);
  });

  it('tinyint(1) becomes boolean only when the run found nothing but 0 and 1', () => {
    expect(mapColumn(col('tinyint(1)'), { tinyintIsBoolean: true })).toMatchObject({ pgType: 'boolean', kind: 'boolean-int' });
    expect(mapColumn(col('tinyint(1) unsigned'), { tinyintIsBoolean: true }).pgType).toBe('smallint');
    expect(isBooleanCandidate(col('tinyint(1)'))).toBe(true);
    expect(isBooleanCandidate(col('tinyint(4)'))).toBe(false);
    expect(isBooleanCandidate(col('tinyint(1)', { extra: 'auto_increment' }))).toBe(false);
  });

  it('an unknown type becomes text with a warning, never silently', () => {
    const m = mapColumn(col('vector(3)', { dataType: 'vector' }));
    expect(m).toMatchObject({ pgType: 'text', kind: 'unknown' });
    expect(m.warning).toMatch(/vector/);
    const s = mapColumn(col('polygon'));
    expect(s).toMatchObject({ pgType: 'text', readAsText: true });
    expect(s.warning).toMatch(/WKT/);
  });

  it('AUTO_INCREMENT is an identity', () => {
    expect(mapColumn(col('int', { extra: 'auto_increment' })).identity).toBe(true);
  });

  it('the documented table names every mapped type', () => {
    expect(MYSQL_TYPE_MAP.length).toBeGreaterThan(20);
    expect(MYSQL_TYPE_MAP.find((r) => r.mysql === 'any other type')?.postgres).toBe('text');
  });
});

describe('enum and set values from COLUMN_TYPE', () => {
  it.each<[string, string[] | null]>([
    ["enum('a','b')", ['a', 'b']],
    ["enum('it''s','x,y','')", ["it's", 'x,y', '']],
    ["set('a\\\\b')", ['a\\b']],
    ['enum(a)', null],
    ["enum('open", null],
  ])('%s', (t, values) => {
    expect(parseEnumValues(t)).toEqual(values);
  });
});

describe('values as COPY text', () => {
  const stats = () => ({ zeroDates: 0 });
  const b = (s: string) => Buffer.from(s, 'utf8');

  it('NULL is \\N for every type', () => {
    expect(copyValue(mapColumn(col('int')), null, stats())).toBe('\\N');
    expect(copyValue(mapColumn(col('blob')), null, stats())).toBe('\\N');
  });

  it('integers, decimals and floats keep every digit', () => {
    expect(copyValue(mapColumn(col('bigint unsigned')), b('18446744073709551615'), stats())).toBe('18446744073709551615');
    expect(copyValue(mapColumn(col('decimal(30,10)', { dataType: 'decimal', precision: 30, scale: 10 })), b('-12345678901234567890.0123456789'), stats())).toBe(
      '-12345678901234567890.0123456789',
    );
    expect(copyValue(mapColumn(col('double')), b('1.5e-300'), stats())).toBe('1.5e-300');
    expect(() => copyValue(mapColumn(col('int')), b('12; drop'), stats())).toThrow(MysqlValueError);
  });

  it('booleans and bits', () => {
    const bool = mapColumn(col('tinyint(1)'), { tinyintIsBoolean: true });
    expect(copyValue(bool, b('1'), stats())).toBe('t');
    expect(copyValue(bool, b('0'), stats())).toBe('f');
    expect(() => copyValue(bool, b('2'), stats())).toThrow(MysqlValueError);
    expect(copyValue(mapColumn(col('bit(1)', { dataType: 'bit', precision: 1 })), Buffer.from([1]), stats())).toBe('t');
    expect(copyValue(mapColumn(col('bit(12)', { dataType: 'bit', precision: 12 })), Buffer.from([0x0a, 0xbc]), stats())).toBe('101010111100');
    expect(copyValue(mapColumn(col('bit(3)', { dataType: 'bit', precision: 3 })), Buffer.from([0x05]), stats())).toBe('101');
  });

  it('binary as bytea hex, escaped for COPY', () => {
    expect(copyValue(mapColumn(col('varbinary(4)', { dataType: 'varbinary' })), Buffer.from([0, 1, 0xff]), stats())).toBe('\\\\x0001ff');
  });

  it('text is escaped for COPY, NUL and invalid UTF-8 fail their table', () => {
    const text = mapColumn(col('text'));
    expect(copyValue(text, b('a\tb\nc\\d\re'), stats())).toBe('a\\tb\\nc\\\\d\\re');
    expect(copyValue(text, b('héllo 🙂'), stats())).toBe('héllo 🙂');
    expect(() => copyValue(text, b('a\u0000b'), stats())).toThrow(/NUL/);
    expect(() => copyValue(text, Buffer.from([0xc3, 0x28]), stats())).toThrow(/UTF-8/);
    expect(() => copyEscape('x\u0000', 'c')).toThrow(MysqlValueError);
  });

  it('zero dates become NULL and are counted; timestamps are UTC', () => {
    const s = stats();
    const date = mapColumn(col('date'));
    expect(copyValue(date, b('0000-00-00'), s)).toBe('\\N');
    expect(copyValue(date, b('2024-00-10'), s)).toBe('\\N');
    expect(copyValue(mapColumn(col('datetime')), b('0000-00-00 00:00:00'), s)).toBe('\\N');
    expect(s.zeroDates).toBe(3);
    expect(copyValue(date, b('2024-02-29'), s)).toBe('2024-02-29');
    expect(copyValue(mapColumn(col('timestamp(6)', { dataType: 'timestamp', datetimePrecision: 6 })), b('2024-05-06 07:08:09.123456'), s)).toBe(
      '2024-05-06 07:08:09.123456+00',
    );
    expect(() => copyValue(date, b('2024-01-01; x'), s)).toThrow(MysqlValueError);
  });

  it('TIME as an interval, including durations past a day', () => {
    const t = mapColumn(col('time'));
    expect(copyValue(t, b('838:59:59'), stats())).toBe('838:59:59');
    expect(copyValue(t, b('-01:30:00.500000'), stats())).toBe('-01:30:00.500000');
  });

  it('SET as a text array', () => {
    const set = mapColumn(col("set('a','b c','q\"')", { dataType: 'set' }));
    expect(copyValue(set, b(''), stats())).toBe('{}');
    expect(copyValue(set, b('a,b c'), stats())).toBe('{"a","b c"}');
    expect(copyValue(set, b('q"'), stats())).toBe('{"q\\\\""}');
  });

  it('JSON passes as text', () => {
    expect(copyValue(mapColumn(col('json')), b('{"a": [1, "x\\ty"]}'), stats())).toBe('{"a": [1, "x\\\\ty"]}');
  });

  it('one row is one line; a row with the wrong number of columns is refused', () => {
    const maps = [mapColumn(col('int')), mapColumn(col('text'))];
    expect(copyLine(maps, [b('1'), b('x')], stats())).toBe('1\tx\n');
    expect(() => copyLine(maps, [b('1')], stats())).toThrow(MysqlValueError);
  });
});
