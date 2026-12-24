import { lastValueFrom, of } from 'rxjs';
import { textCode, withJobTextCodes, withTextCodes } from './text-codes';
import { TextCodesInterceptor } from './text-codes.interceptor';

const GONE = '2 selected table(s) no longer exist at the source: a, b.';
const GONE_CODE = { code: 'SELECTED_TABLES_GONE', params: { count: 2, tables: 'a, b' } };

describe('textCode', () => {
  it('reads the code and the values of a line', () => {
    expect(textCode(GONE)).toEqual(GONE_CODE);
    expect(textCode('Comparing tables...')).toEqual({ code: 'PROGRESS_COMPARING_TABLES' });
    expect(textCode('Table 3 of 12: public.todos')).toEqual({
      code: 'PROGRESS_TABLE_OF',
      params: { index: 3, total: 12, table: 'public.todos' },
    });
  });

  it('reads sizes in bytes and numbers with separators', () => {
    expect(textCode('The source database holds 1.5 GB; this team can migrate up to 500 MB. Pick fewer tables, or move to a larger plan.')).toEqual({
      code: 'SOURCE_TOO_LARGE_TABLES',
      params: { sizeBytes: 1.5 * 1024 ** 3, limitBytes: 500 * 1024 ** 2 },
    });
    expect(textCode('File 2: processed 12,000 rows')).toEqual({ code: 'PROGRESS_FILE_ROWS', params: { file: '2', count: 12000 } });
  });

  it('knows a line of a stored report by the words of the version that wrote it', () => {
    const line = (button: string) => `3 auth user(s) restored without their passwords: backups do not carry password hashes. Each user signs in again after a password reset (Authentication → Users → ${button}).`;
    for (const button of ['Reset password', 'Send password reset']) expect(textCode(line(button))).toEqual({ code: 'RESTORE_USERS_WITHOUT_PASSWORDS', params: { count: 3 } });
  });

  it('keeps every limit of a sampled document', () => {
    const line = (size: string) => `2 of 50 sampled documents in "a" break the document size${size}, nesting (32) or array (10000) limits and would be skipped.`;
    const params = { count: 2, sampled: 50, collection: '"a"', depth: 32, items: 10000 };
    expect(textCode(line(' (1024 KB)'))).toEqual({ code: 'SAMPLE_OVER_LIMITS_SIZE', params: { ...params, size: 1024 } });
    expect(textCode(line(''))).toEqual({ code: 'SAMPLE_OVER_LIMITS', params });
  });

  it('gives a line inside a line its own code', () => {
    expect(textCode('id → id (integer): not an integer: "x"')).toEqual({
      code: 'CELL_IN_COLUMN',
      params: { column: 'id', target: 'id', type: 'integer', reason: 'not an integer: "x"' },
      nested: { reason: { code: 'CELL_INTEGER', params: { value: 'x' } } },
    });
  });

  it('gives the reasons we write ourselves a code, and leaves the words of another program as text', () => {
    expect(textCode('Table "a": primary key not added — rows are not unique on (id, k): 3 duplicate value group(s), 1 row(s) with a null key column.')).toMatchObject({
      code: 'PRIMARY_KEY_NOT_ADDED',
      nested: { error: { code: 'KEY_NOT_UNIQUE', params: { columns: 'id, k', groups: 3, rows: 1 } } },
    });
    expect(textCode('Table "a": primary key not added — rows are not unique on (id): 3 duplicate value group(s).')?.nested?.error.code).toBe('KEY_DUPLICATES');
    expect(textCode('Table "a": primary key not added — must be owner of table a.')).toEqual({
      code: 'PRIMARY_KEY_NOT_ADDED',
      params: { table: 'a', error: 'must be owner of table a' },
    });
    expect(textCode('Storage object "b/c" was skipped: it is larger than the 2.0 GB allowed for one object here.')?.nested).toEqual({
      error: { code: 'OBJECT_TOO_LARGE', params: { limitBytes: 2 * 1024 ** 3 } },
    });
    expect(textCode('Storage object skipped: b/c.png: Storage limit exceeded. Your Free plan allows 500 MB of storage. Please upgrade for more storage.')).toMatchObject({
      code: 'RESTORE_OBJECT_REFUSED',
      params: { object: 'b/c.png' },
      nested: { reason: { code: 'PLAN_STORAGE_LIMIT', params: { plan: 'Free', limit: '500 MB' } } },
    });
    expect(textCode('Storage object skipped: b/c.png')?.code).toBe('RESTORE_OBJECT_SKIPPED');
  });

  it('answers null for the message of another program, an overlong line and anything that is no text', () => {
    for (const text of ['ERROR:  relation "x" does not exist', '', null, undefined, 7, { a: 1 }, GONE + 'x'.repeat(5_000)]) {
      expect(textCode(text)).toBeNull();
    }
  });

  it('stays fast on a line made to be hard to read', () => {
    const started = Date.now();
    for (let i = 0; i < 20; i++) textCode('Table "'.repeat(500));
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('withTextCodes', () => {
  it('adds the codes of every line and leaves the lines and the source as they are', () => {
    const report = {
      warnings: [GONE, 'a line nobody knows'],
      notMigrated: [{ kind: 'document', name: 'x', reason: 'Document nested deeper than 8 levels' }],
      tables: [{ table: 'a', note: null }],
      proposal: { notes: ['Comparing tables...'], notMigrated: [] },
    };
    const before = structuredClone(report);
    const out = withTextCodes(report) as typeof report & { textCodes: object };
    expect(out.textCodes).toEqual({
      [GONE]: GONE_CODE,
      'Document nested deeper than 8 levels': { code: 'DOCUMENT_DEPTH_LIMIT', params: { limit: 8 } },
      'Comparing tables...': { code: 'PROGRESS_COMPARING_TABLES' },
    });
    expect(report).toEqual(before);
    expect({ ...out, textCodes: undefined }).toEqual({ ...before, textCodes: undefined });
  });

  it('covers the last sync of a stored import log', () => {
    expect(withTextCodes({ warnings: [], lastSync: { warnings: [GONE] } })).toEqual({
      warnings: [],
      lastSync: { warnings: [GONE], textCodes: { [GONE]: GONE_CODE } },
    });
  });

  it('returns anything without such a line unchanged', () => {
    for (const body of [null, undefined, 'text', 4, [GONE], { warnings: ['unknown'] }, { warnings: 'not a list' }]) {
      expect(withTextCodes(body)).toBe(body);
    }
  });

  it('is not misled by a line that is named like a property of every object', () => {
    expect(withTextCodes({ warnings: ['__proto__', 'constructor', GONE] })).toMatchObject({ textCodes: { [GONE]: GONE_CODE } });
  });
});

describe('withJobTextCodes', () => {
  it('gives the progress line and the reports of a job their codes', () => {
    expect(
      withJobTextCodes({
        id: '1',
        state: 'active',
        progress: { percent: 5, detail: 'Comparing tables...', progress: { warnings: [GONE] } },
        result: { badRowsSample: [{ row: 1, reason: 'NULL not allowed' }] },
      }),
    ).toEqual({
      id: '1',
      state: 'active',
      progress: {
        percent: 5,
        detail: 'Comparing tables...',
        detailCode: { code: 'PROGRESS_COMPARING_TABLES' },
        progress: { warnings: [GONE], textCodes: { [GONE]: GONE_CODE } },
      },
      result: {
        badRowsSample: [{ row: 1, reason: 'NULL not allowed' }],
        textCodes: { 'NULL not allowed': { code: 'CELL_NULL' } },
      },
    });
  });

  it('leaves a job without progress or result alone', () => {
    expect(withJobTextCodes({ id: '1', progress: 0, result: undefined })).toEqual({ id: '1', progress: 0, result: undefined });
  });
});

describe('TextCodesInterceptor', () => {
  it('adds the codes to an answer', async () => {
    const next = { handle: () => of({ warnings: [GONE] }) };
    await expect(lastValueFrom(new TextCodesInterceptor().intercept({} as never, next))).resolves.toEqual({
      warnings: [GONE],
      textCodes: { [GONE]: GONE_CODE },
    });
  });
});
