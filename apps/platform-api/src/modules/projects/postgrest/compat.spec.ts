import {
  CsvBodyError,
  csvToRows,
  acceptSupported,
  rowsToCsv,
  wantsCsv,
  compatMode,
  contentRange,
  explicitDialect,
  isSupabaseCompat,
  parseColumnsParam,
  parsePrefer,
  parseRangeHeader,
  rangeStatus,
  requestedProfile,
  wantsObject,
} from './compat';

const env = (REST_SUPABASE_COMPAT?: string) => (REST_SUPABASE_COMPAT === undefined ? {} : { REST_SUPABASE_COMPAT });

describe('isSupabaseCompat — who gets the PostgREST wire format', () => {
  it('recognises supabase-js by X-Client-Info', () => {
    expect(isSupabaseCompat({ 'x-client-info': 'supabase-js-node/2.100.1' }, env())).toBe(true);
    expect(isSupabaseCompat({ 'x-client-info': 'supabase-js-web/2.100.1' }, env())).toBe(true);
    expect(isSupabaseCompat({ 'x-client-info': 'postgrest-js/2.103.2' }, env())).toBe(true);
    expect(isSupabaseCompat({ 'x-client-info': 'supabase-py/2.0' }, env())).toBe(true);
  });

  it('recognises bare postgrest-js by its profile headers', () => {
    expect(isSupabaseCompat({ 'accept-profile': 'public' }, env())).toBe(true);
    expect(isSupabaseCompat({ 'content-profile': 'public' }, env())).toBe(true);
  });

  it('recognises a PostgREST media type and the explicit opt-in', () => {
    expect(isSupabaseCompat({ accept: 'application/vnd.pgrst.object+json' }, env())).toBe(true);
    expect(isSupabaseCompat({ 'x-basefyio-compat': 'PostgREST' }, env())).toBe(true);
  });

  it('leaves basefyio-js / basefyio-python and plain fetch alone', () => {
    expect(isSupabaseCompat({}, env())).toBe(false);
    expect(isSupabaseCompat({ accept: 'application/json', 'x-client-info': 'basefyio-js/1.0' }, env())).toBe(false);
    expect(isSupabaseCompat({ 'x-supabase-api-version': '2024-01-01' }, env())).toBe(false);
  });

  it('honours the kill switch', () => {
    expect(isSupabaseCompat({ 'accept-profile': 'public' }, env('off'))).toBe(false);
    expect(isSupabaseCompat({}, env('always'))).toBe(true);
    expect(compatMode(env('nonsense'))).toBe('auto');
  });

  // #327: the dialect no longer has to be guessed from headers a fetch wrapper may drop.
  it('takes an explicit choice from ?compat= when no header is sent', () => {
    expect(isSupabaseCompat({}, env(), { compat: 'postgrest' })).toBe(true);
    expect(isSupabaseCompat({}, env(), { compat: ['platform', 'PostgREST'] })).toBe(true);
    expect(isSupabaseCompat({}, env(), { compat: 'eq.1' })).toBe(false);
  });

  it('lets an explicit platform choice override the detected PostgREST headers', () => {
    expect(isSupabaseCompat({ 'accept-profile': 'public' }, env(), { compat: 'platform' })).toBe(false);
    expect(isSupabaseCompat({ 'x-client-info': 'supabase-js/2', 'x-basefyio-compat': 'platform' }, env())).toBe(false);
  });

  it('prefers the header over the query parameter', () => {
    expect(explicitDialect({ 'x-basefyio-compat': 'platform' }, { compat: 'postgrest' })).toBe('platform');
    expect(explicitDialect({}, { compat: 'postgrest' })).toBe('postgrest');
    expect(explicitDialect({ 'x-basefyio-compat': 'other' }, {})).toBeNull();
  });

  it('still lets the server switch win over an explicit choice', () => {
    expect(isSupabaseCompat({ 'x-basefyio-compat': 'postgrest' }, env('off'))).toBe(false);
    expect(isSupabaseCompat({}, env('always'), { compat: 'platform' })).toBe(true);
  });
});

describe('parsePrefer', () => {
  it('splits comma-joined values the way Node presents repeated headers', () => {
    const p = parsePrefer('return=representation, count=exact');
    expect(p.return).toBe('representation');
    expect(p.count).toBe('exact');
  });

  it('reads upsert and insert hints', () => {
    const p = parsePrefer(['resolution=merge-duplicates', 'missing=default', 'params=single-object']);
    expect(p.resolution).toBe('merge-duplicates');
    expect(p.missing).toBe('default');
    expect(p.params).toBe('single-object');
  });

  it('ignores unknown values but keeps them in raw', () => {
    const p = parsePrefer('return=whatever, tx=commit, bare');
    expect(p.return).toBeUndefined();
    expect(p.raw.get('tx')).toBe('commit');
    expect(p.raw.has('bare')).toBe(false);
  });

  it('tolerates an absent header', () => {
    expect(parsePrefer(undefined).raw.size).toBe(0);
  });
});

describe('wantsObject / acceptSupported', () => {
  it('matches .single() with and without nulls=stripped', () => {
    expect(wantsObject('application/vnd.pgrst.object+json')).toBe(true);
    expect(wantsObject('application/vnd.pgrst.object+json;nulls=stripped')).toBe(true);
    expect(wantsObject('application/json')).toBe(false);
    expect(wantsObject(undefined)).toBe(false);
  });

  it('accepts JSON and the pgrst JSON types, refuses csv, geojson and plans', () => {
    expect(acceptSupported(undefined)).toBe(true);
    expect(acceptSupported('*/*')).toBe(true);
    expect(acceptSupported('application/vnd.pgrst.array+json;nulls=stripped')).toBe(true);
    expect(acceptSupported('text/csv')).toBe(false);
    expect(acceptSupported('application/geo+json')).toBe(false);
    expect(acceptSupported('application/vnd.pgrst.plan+text; for="application/json"')).toBe(false);
  });

  it('accepts text/csv where CSV is served (table reads, #442)', () => {
    expect(acceptSupported('text/csv', { csv: true })).toBe(true);
    expect(acceptSupported('text/csv;q=0', { csv: true })).toBe(false);
    expect(acceptSupported('application/geo+json', { csv: true })).toBe(false);
  });
});

describe('wantsCsv / rowsToCsv (#442)', () => {
  it('takes the first served media type of Accept', () => {
    expect(wantsCsv('text/csv')).toBe(true);
    expect(wantsCsv('text/csv, application/json')).toBe(true);
    expect(wantsCsv('application/json, text/csv')).toBe(false);
    expect(wantsCsv('application/geo+json, text/csv')).toBe(true);
    expect(wantsCsv('*/*')).toBe(false);
    expect(wantsCsv(undefined)).toBe(false);
  });

  it('writes RFC 4180 with a header line, empty NULLs and JSON text for objects', () => {
    const csv = rowsToCsv([
      { id: 1, name: 'plain', note: null, tags: ['a', 'b'], ok: true },
      { id: 2, name: 'has, comma "and" quotes', note: 'line\nbreak', tags: { k: 1 }, ok: false },
    ]);
    expect(csv.split('\n')[0]).toBe('id,name,note,tags,ok');
    expect(csv).toContain('1,plain,,"[""a"",""b""]",true');
    expect(csv).toContain('2,"has, comma ""and"" quotes","line\nbreak","{""k"":1}",false');
    expect(rowsToCsv([])).toBe('');
    expect(rowsToCsv([{ at: new Date('2026-12-13T00:00:00Z') }])).toBe('at\n2026-12-13T00:00:00.000Z');
  });
});

describe('Range / Content-Range', () => {
  it('parses a Range header into offset and limit', () => {
    expect(parseRangeHeader('0-9')).toEqual({ offset: 0, limit: 10 });
    expect(parseRangeHeader('items=20-29', 'items')).toEqual({ offset: 20, limit: 10 });
    expect(parseRangeHeader('5-')).toEqual({ offset: 5 });
  });

  it('rejects other units, inverted and malformed ranges', () => {
    expect(parseRangeHeader('0-9', 'bytes')).toBeNull();
    expect(parseRangeHeader('9-0')).toBeNull();
    expect(parseRangeHeader('abc')).toBeNull();
    expect(parseRangeHeader(undefined)).toBeNull();
  });

  it('renders Content-Range as PostgREST does', () => {
    expect(contentRange(0, 3, 3)).toBe('0-2/3');
    expect(contentRange(10, 5, 100)).toBe('10-14/100');
    expect(contentRange(0, 0, 0)).toBe('*/0');
    expect(contentRange(0, 2, null)).toBe('0-1/*');
    expect(contentRange(0, 0, null)).toBe('*/*');
  });

  it('answers 206 only for a strict subset of a known total', () => {
    expect(rangeStatus(0, 3, 3)).toBe(200);
    expect(rangeStatus(0, 2, 3)).toBe(206);
    expect(rangeStatus(1, 2, 3)).toBe(206);
    expect(rangeStatus(0, 2, null)).toBe(200);
  });
});

describe('profiles and columns', () => {
  it('reads Accept-Profile for reads and Content-Profile for writes', () => {
    expect(requestedProfile({ 'accept-profile': 'public', 'content-profile': 'other' }, 'GET')).toBe('public');
    expect(requestedProfile({ 'accept-profile': 'public', 'content-profile': 'other' }, 'POST')).toBe('other');
    expect(requestedProfile({}, 'GET')).toBeUndefined();
  });

  it('strips the quotes postgrest-js puts around column names', () => {
    expect(parseColumnsParam('"a","b"')).toEqual(['a', 'b']);
    expect(parseColumnsParam('a, b')).toEqual(['a', 'b']);
    expect(parseColumnsParam(undefined)).toBeUndefined();
    expect(parseColumnsParam('')).toBeUndefined();
  });
});

describe('csvToRows (#442)', () => {
  it('reads a header and rows as PostgREST does: values as text, NULL as null, empty as empty string', () => {
    expect(csvToRows('name,age,note\nJ Doe,62,NULL\nJane,,""\n')).toEqual([
      { name: 'J Doe', age: '62', note: null },
      { name: 'Jane', age: '', note: '' },
    ]);
  });

  it('honours RFC 4180 quoting, CRLF and a byte order mark', () => {
    expect(csvToRows('\uFEFFid,title\r\n1,"a, ""b""\r\nc"\r\n')).toEqual([{ id: '1', title: 'a, "b"\r\nc' }]);
  });

  it('round-trips what rowsToCsv writes', () => {
    const rows = [{ id: '1', title: 'x,y' }, { id: '2', title: ' lead' }];
    expect(csvToRows(rowsToCsv(rows))).toEqual(rows);
  });

  it('answers no rows for an empty body or a header alone', () => {
    expect(csvToRows('')).toEqual([]);
    expect(csvToRows('a,b\n')).toEqual([]);
  });

  it('refuses malformed CSV with a message naming the fault', () => {
    expect(() => csvToRows('a,b\n1\n')).toThrow(new CsvBodyError('CSV line 2 has 1 fields, the header has 2'));
    expect(() => csvToRows('a,a\n1,2')).toThrow(CsvBodyError);
    expect(() => csvToRows('a,\n1,2')).toThrow(CsvBodyError);
    expect(() => csvToRows('a\n"open')).toThrow(/unterminated/);
    expect(() => csvToRows('a\n"x"y')).toThrow(/after a closing quote/);
    expect(() => csvToRows('a\nx"y')).toThrow(/quote inside an unquoted field/);
  });

  // A body is bounded by 10 MB, but empty fields under a wide header used to cost tens of bytes of
  // heap each: 10 MB of commas held hundreds of MB and a second of CPU. Width and values are capped,
  // and parsing stops as soon as a cap is passed.
  const header = (n: number) => Array.from({ length: n }, (_, i) => `c${i + 1}`).join(',');
  const emptyRows = (cols: number, rows: number) => `${','.repeat(cols - 1)}\n`.repeat(rows);

  it('takes a header of up to 1600 columns (the Postgres table limit) and refuses a wider one', () => {
    expect(csvToRows(`${header(1600)}\n${emptyRows(1600, 1)}`)[0]).toHaveProperty('c1600', '');
    expect(() => csvToRows(`${header(1601)}\n${emptyRows(1601, 1)}`)).toThrow(
      new CsvBodyError('CSV header has more than 1600 columns'),
    );
  });

  it('refuses a body of more than 500,000 values (rows x columns)', () => {
    expect(csvToRows(`${header(1000)}\n${emptyRows(1000, 500)}`)).toHaveLength(500);
    expect(() => csvToRows(`${header(1000)}\n${emptyRows(1000, 501)}`)).toThrow(
      new CsvBodyError('CSV body has more than 500000 values (rows x columns); split it into smaller inserts'),
    );
  });

  it('still refuses more than 100,000 rows', () => {
    expect(csvToRows(`a\n${'1\n'.repeat(100_000)}`)).toHaveLength(100_000);
    expect(() => csvToRows(`a\n${'1\n'.repeat(100_001)}`)).toThrow(new CsvBodyError('CSV body has more than 100000 rows'));
  });

  it('does not let one over-long line grow without bound', () => {
    expect(() => csvToRows(`a,b\n${','.repeat(1_000_000)}\n`)).toThrow(
      new CsvBodyError('CSV line 2 has 1000001 fields, the header has 2'),
    );
    expect(() => csvToRows(','.repeat(1_000_000))).toThrow(new CsvBodyError('CSV header has more than 1600 columns'));
  });

  it('keeps the order of faults: a broken quote later in the body still wins over a short line', () => {
    expect(() => csvToRows('a,b\n1\n"open')).toThrow(/unterminated/);
    expect(() => csvToRows('a,a\n1\n"x"y')).toThrow(/after a closing quote/);
    expect(() => csvToRows('a,a\n1\n')).toThrow(new CsvBodyError('CSV header names a column twice'));
  });

  // Values are slices of the body, not built a character at a time (which cost ~30 bytes of heap per
  // character), and one value may not exceed 1 MiB.
  const MiB = 1024 * 1024;
  const tooLong = new CsvBodyError('CSV has a value longer than 1048576 characters; send large values in a JSON body');
  const heapGrowth = (fn: () => unknown) => {
    const before = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    let result: unknown;
    try {
      result = fn();
    } catch (e) {
      result = e;
    }
    return { result, ms: Date.now() - t0, mb: (process.memoryUsage().heapUsed - before) / MiB };
  };

  it('takes a value of exactly 1 MiB, quoted, unquoted or made of "" escapes, and refuses one character more', () => {
    expect(csvToRows(`a\n${'x'.repeat(MiB)}\n`)[0].a).toBe('x'.repeat(MiB));
    expect(csvToRows(`a\n"${'y'.repeat(MiB - 2)},\n"\n`)[0].a).toBe(`${'y'.repeat(MiB - 2)},\n`);
    expect(csvToRows(`a\n"${'""'.repeat(MiB)}"`)[0].a).toBe('"'.repeat(MiB));
    expect(() => csvToRows(`a\n${'x'.repeat(MiB + 1)}\n`)).toThrow(tooLong);
    expect(() => csvToRows(`a\n"${'y'.repeat(MiB + 1)}"\n`)).toThrow(tooLong);
    expect(() => csvToRows(`a\n"${'""'.repeat(MiB)}x"`)).toThrow(tooLong);
    expect(() => csvToRows(`${'h'.repeat(MiB + 1)}\n1\n`)).toThrow(tooLong);
  });

  it('keeps quoted values exact across "" escapes, separators and line breaks', () => {
    expect(csvToRows('a,b\r\n"x""y""","""z"\r\n"",""""\n')).toEqual([
      { a: 'x"y"', b: '"z' },
      { a: '', b: '"' },
    ]);
  });

  it.each([
    ['an unquoted value', `a\n${'x'.repeat(10 * MiB - 3)}\n`],
    ['a quoted value that runs to the end of the body', `a\n"${'x'.repeat(10 * MiB - 4)}`],
    ['a closed quoted value', `a\n"${'x'.repeat(10 * MiB - 6)}"\n`],
    ['a quoted value of "" escapes', `a\n"${'""'.repeat(5 * MiB - 4)}"\n`],
  ])('refuses 10 MB in %s fast and with bounded heap', (_label, body) => {
    const { result, ms, mb } = heapGrowth(() => csvToRows(body));
    expect(result).toEqual(tooLong);
    expect(ms).toBeLessThan(500);
    expect(mb).toBeLessThan(64);
  });

  it('takes 1600 very long column names without copying them a character at a time', () => {
    const body = `${Array.from({ length: 1600 }, (_, i) => 'n'.repeat(6000) + i).join(',')}\n`;
    const { result, mb } = heapGrowth(() => csvToRows(body));
    expect(result).toEqual([]);
    expect(mb).toBeLessThan(64);
  });

  it('holds 100,000 rows of 100-character values in bounded heap', () => {
    const body = `a\n${`${'x'.repeat(100)}\n`.repeat(100_000)}`;
    const { result, mb } = heapGrowth(() => csvToRows(body));
    expect(result).toHaveLength(100_000);
    expect((result as Array<{ a: string }>)[99_999].a).toBe('x'.repeat(100));
    expect(mb).toBeLessThan(96);
  });

  it.each([1000, 1600])('refuses 10 MB of empty fields under a %i-column header fast and with bounded heap', (cols) => {
    const body = `${header(cols)}\n${emptyRows(cols, Math.ceil((10 * 1024 * 1024) / cols))}`;
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    expect(() => csvToRows(body)).toThrow(/more than 500000 values/);
    const ms = Date.now() - t0;
    const grewMb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;
    expect(ms).toBeLessThan(500);
    expect(grewMb).toBeLessThan(128);
  });
});
