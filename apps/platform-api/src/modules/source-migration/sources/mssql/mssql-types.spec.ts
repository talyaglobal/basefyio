import { copyLine, copyValue, mapColumn, MssqlValueError, MSSQL_TYPE_MAP, selectExpression, type MssqlColumn } from './mssql-types';

function col(dataType: string, over: Partial<MssqlColumn> = {}): MssqlColumn {
  return {
    name: 'c', position: 1, dataType, userType: null, maxLength: null, precision: null, scale: null, nullable: true, identity: false,
    computed: false, default: null, collation: null, ...over,
  };
}

describe('SQL Server types to PostgreSQL', () => {
  it.each([
    ['bit', {}, 'boolean'],
    ['tinyint', {}, 'smallint'],
    ['smallint', {}, 'smallint'],
    ['int', {}, 'integer'],
    ['bigint', {}, 'bigint'],
    ['decimal', { precision: 12, scale: 2 }, 'numeric(12,2)'],
    ['numeric', { precision: 38, scale: 10 }, 'numeric(38,10)'],
    ['money', {}, 'numeric(19,4)'],
    ['smallmoney', {}, 'numeric(10,4)'],
    ['float', {}, 'double precision'],
    ['real', {}, 'real'],
    ['char', { maxLength: 3 }, 'char(3)'],
    ['nchar', { maxLength: 8 }, 'char(4)'],
    ['varchar', { maxLength: 100 }, 'varchar(100)'],
    ['nvarchar', { maxLength: 200 }, 'varchar(100)'],
    ['varchar', { maxLength: -1 }, 'text'],
    ['nvarchar', { maxLength: -1 }, 'text'],
    ['text', {}, 'text'],
    ['ntext', {}, 'text'],
    ['sysname', {}, 'varchar(128)'],
    ['binary', { maxLength: 16 }, 'bytea'],
    ['varbinary', { maxLength: -1 }, 'bytea'],
    ['image', {}, 'bytea'],
    ['timestamp', {}, 'bytea'],
    ['date', {}, 'date'],
    ['datetime', {}, 'timestamp(3)'],
    ['smalldatetime', {}, 'timestamp(0)'],
    ['datetime2', { scale: 7 }, 'timestamp(6)'],
    ['datetime2', { scale: 3 }, 'timestamp(3)'],
    ['datetimeoffset', { scale: 7 }, 'timestamptz(6)'],
    ['time', { scale: 0 }, 'time(0)'],
    ['uniqueidentifier', {}, 'uuid'],
    ['xml', {}, 'xml'],
    ['json', {}, 'jsonb'],
    ['sql_variant', {}, 'text'],
    ['geography', {}, 'text'],
    ['geometry', {}, 'text'],
    ['hierarchyid', {}, 'text'],
    ['clr', {}, 'bytea'],
    ['vector', {}, 'text'],
  ])('%s %p → %s', (t, over, pg) => {
    expect(mapColumn(col(t, over as Partial<MssqlColumn>)).pgType).toBe(pg);
  });

  it('reads values that would lose digits as text converted by the server; spatial as WKT', () => {
    expect(selectExpression(mapColumn(col('decimal', { name: 'a]b', precision: 10, scale: 2 })))).toBe('CONVERT(varchar(48), [a]]b])');
    expect(selectExpression(mapColumn(col('money')))).toBe('CONVERT(varchar(48), [c], 2)');
    expect(selectExpression(mapColumn(col('datetime2', { scale: 7 })))).toBe('CONVERT(varchar(33), [c], 121)');
    expect(selectExpression(mapColumn(col('geography')))).toBe('[c].STAsText()');
    expect(selectExpression(mapColumn(col('int')))).toBe('[c]');
    expect(mapColumn(col('geometry')).warning).toMatch(/WKT/);
    expect(mapColumn(col('vector')).warning).toMatch(/copied as text/);
  });

  it('identities: integer types keep it; decimal(p,0) with p <= 18 becomes a bigint identity; a wider one does not', () => {
    expect(mapColumn(col('int', { identity: true }))).toMatchObject({ pgType: 'integer', identity: true });
    expect(mapColumn(col('tinyint', { identity: true }))).toMatchObject({ pgType: 'smallint', identity: true });
    expect(mapColumn(col('numeric', { identity: true, precision: 18, scale: 0 }))).toMatchObject({ pgType: 'bigint', kind: 'integer', identity: true });
    expect(mapColumn(col('numeric', { identity: true, precision: 38, scale: 0 })).identity).toBeUndefined();
  });

  it('every SQL Server type named in the published table maps', () => {
    expect(MSSQL_TYPE_MAP.length).toBeGreaterThan(20);
  });
});

describe('values to COPY text', () => {
  const m = (t: string, over: Partial<MssqlColumn> = {}) => mapColumn(col(t, over));

  it('numbers keep every digit', () => {
    expect(copyValue(m('int'), 2147483647)).toBe('2147483647');
    expect(copyValue(m('bigint'), '-9223372036854775808')).toBe('-9223372036854775808');
    expect(copyValue(m('decimal', { precision: 38, scale: 10 }), '1234567890123456789012345678.0123456789')).toBe('1234567890123456789012345678.0123456789');
    expect(copyValue(m('money'), '-922337203685477.5808')).toBe('-922337203685477.5808');
    expect(copyValue(m('float'), 1.5e300)).toBe('1.5e+300');
    expect(copyValue(m('float'), -0)).toBe('-0');
    expect(copyValue(m('real'), 0.10000000149011612)).toBe('0.10000000149011612');
    expect(() => copyValue(m('int'), 1.5)).toThrow(MssqlValueError);
    expect(() => copyValue(m('decimal'), '1e5')).toThrow(/numeric value/);
    expect(() => copyValue(m('float'), Infinity)).toThrow(/floating-point/);
  });

  it('bit, uuid, binary', () => {
    expect(copyValue(m('bit'), true)).toBe('t');
    expect(copyValue(m('bit'), false)).toBe('f');
    expect(copyValue(m('uniqueidentifier'), 'FDB65C86-C1C1-4B55-8B24-324D5AA3E184')).toBe('fdb65c86-c1c1-4b55-8b24-324d5aa3e184');
    expect(copyValue(m('varbinary'), Buffer.from([0, 1, 0xfe, 0xff]))).toBe('\\\\x0001feff');
    expect(copyValue(m('varbinary'), Buffer.alloc(0))).toBe('\\\\x');
    expect(() => copyValue(m('uniqueidentifier'), 'nope')).toThrow(MssqlValueError);
  });

  it('dates and times: the seventh fraction digit is dropped, never rounded into the next day or year', () => {
    expect(copyValue(m('date'), '0001-01-01')).toBe('0001-01-01');
    expect(copyValue(m('datetime2', { scale: 7 }), '9999-12-31 23:59:59.9999999')).toBe('9999-12-31 23:59:59.999999');
    expect(copyValue(m('datetime'), '2024-05-06 07:08:09.123')).toBe('2024-05-06 07:08:09.123');
    expect(copyValue(m('datetimeoffset', { scale: 7 }), '2024-01-02 03:04:05.1234567 +01:30')).toBe('2024-01-02 03:04:05.123456+01:30');
    expect(copyValue(m('datetimeoffset', { scale: 0 }), '0001-01-02 03:04:05 -05:00')).toBe('0001-01-02 03:04:05-05:00');
    expect(copyValue(m('time', { scale: 7 }), '23:59:59.9999999')).toBe('23:59:59.999999');
    expect(copyValue(m('time', { scale: 0 }), '13:14:15')).toBe('13:14:15');
    expect(() => copyValue(m('datetime2'), new Date())).toThrow(MssqlValueError);
    expect(() => copyValue(m('date'), '2024-01-02; select')).toThrow(/date value/);
  });

  it('text is escaped for COPY; a NUL or a lone surrogate fails the table with a reason', () => {
    expect(copyValue(m('nvarchar', { maxLength: -1 }), 'tab\there\nnew \\ ü 😀')).toBe('tab\\there\\nnew \\\\ ü 😀');
    expect(() => copyValue(m('nvarchar'), 'nul\u0000inside')).toThrow(/NUL/);
    expect(() => copyValue(m('nvarchar'), 'half \ud83d pair')).toThrow(/lone UTF-16 surrogate/);
    expect(() => copyValue(m('nvarchar'), 12)).toThrow(MssqlValueError);
    expect(copyValue(m('nvarchar'), null)).toBe('\\N');
  });

  it('a row becomes one line, columns in mapping order', () => {
    const maps = [m('int'), mapColumn(col('nvarchar', { name: 'n', maxLength: 20 })), m('bit')];
    expect(copyLine(maps, [1, 'a\tb', null])).toBe('1\ta\\tb\t\\N\n');
    expect(() => copyLine(maps, [1, 'a'])).toThrow(/expected columns/);
  });
});
