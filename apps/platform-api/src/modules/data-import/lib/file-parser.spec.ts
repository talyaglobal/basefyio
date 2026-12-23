import * as XLSX from 'xlsx';
import { inferColumnType } from './type-inferrer';
import {
  detectFormat,
  ImportFileError,
  parseJsonRecords,
  samplePreview,
  streamRows,
} from './file-parser';

function xlsxBuffer(rows: unknown[][]): Buffer {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

describe('file-parser', () => {
  describe('row counts', () => {
    it('counts records, not newlines, when a quoted field contains line breaks', () => {
      const csv = 'id,note\n1,"first\nline"\n2,b\n3,c\n4,"x\r\ny"\n';
      const p = samplePreview(Buffer.from(csv), 'csv');
      expect(p.totalRowsApprox).toBe(4);
      expect(p.totalRowsExact).toBe(true);
    });

    it('counts the last row when the file does not end with a newline', () => {
      const lines = ['id'];
      for (let i = 1; i <= 5000; i++) lines.push(String(i));
      const p = samplePreview(Buffer.from(lines.join('\n')), 'csv', 1000);
      // Only 1000 rows feed the preview, but the in-memory file is counted exactly.
      expect(p.rows).toHaveLength(1000);
      expect(p.totalRowsApprox).toBe(5000);
      expect(p.totalRowsExact).toBe(true);

      const small = samplePreview(Buffer.from('id\n1\n2\n3'), 'csv');
      expect(small.totalRowsApprox).toBe(3);
    });

    it('extrapolates the total from a slice of a larger file', () => {
      const lines = ['id,name'];
      for (let i = 1; i <= 5000; i++) lines.push(`${String(i).padStart(5, '0')},row`);
      const p = samplePreview(Buffer.from(lines.join('\n')), 'csv', 1000, true, { truncated: true });
      expect(p.totalRowsExact).toBe(false);
      expect(Math.abs(p.totalRowsApprox - 5000)).toBeLessThan(50);
    });

    it('reports the real row count of a workbook bigger than the preview', () => {
      const rows: unknown[][] = [['id', 'name']];
      for (let i = 1; i <= 30; i++) rows.push([i, `n${i}`]);
      const p = samplePreview(xlsxBuffer(rows), 'xlsx', 10);
      expect(p.rows).toHaveLength(10);
      expect(p.totalRowsApprox).toBe(30);
      expect(p.totalRowsExact).toBe(false);

      const whole = samplePreview(xlsxBuffer(rows), 'xlsx', 1000);
      expect(whole.totalRowsApprox).toBe(30);
      expect(whole.totalRowsExact).toBe(true);
    });
  });

  describe('encodings and bad files', () => {
    it('decodes a Windows-1254 CSV and says so in a warning', () => {
      const body = Buffer.concat([
        Buffer.from('ad,şehir\n'.replace('ş', 's')),
        Buffer.from([0xc7, 0x61, 0x6e, 0x61, 0x6b, 0x6b, 0x61, 0x6c, 0x65, 0x2c, 0xdd, 0x7a, 0x6d, 0x69, 0x72, 0x0a]),
      ]);
      const p = samplePreview(body, 'csv');
      expect(p.encoding).toBe('windows-1254');
      expect(p.rows[0]).toEqual(['Çanakkale', 'İzmir']);
      expect(p.warnings.join(' ')).toMatch(/Windows-1254/);
    });

    it('rejects binary data and workbooks saved with a .csv name', () => {
      expect(() =>
        samplePreview(Buffer.from([0x00, 0x01, 0x02, 0x03, 0x41, 0x00]), 'csv'),
      ).toThrow(ImportFileError);
      expect(() => samplePreview(xlsxBuffer([['a'], [1]]), 'csv')).toThrow(/Excel workbook/);
    });

    it('warns when the file has a header but no data rows', () => {
      const p = samplePreview(Buffer.from('id,name\n'), 'csv');
      expect(p.rows).toHaveLength(0);
      expect(p.warnings.join(' ')).toMatch(/no data rows/);
    });
  });

  describe('XLSX dates (#81)', () => {
    /** A workbook whose cells hold Excel serials with a number format, the way Excel stores dates. */
    function serialBuffer(cells: Array<[number, string]>, date1904 = false): Buffer {
      const ws: XLSX.WorkSheet = { '!ref': `A1:A${cells.length + 1}`, A1: { t: 's', v: 'when' } };
      cells.forEach(([v, z], i) => {
        ws[`A${i + 2}`] = { t: 'n', v, z };
      });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'S');
      if (date1904) wb.Workbook = { WBProps: { date1904: true } };
      return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    }

    it('keeps the time of a date-time cell and returns ISO text, not "1/1/26"', () => {
      // 46023.5 = 2026-01-01 12:00:00 in the 1900 system.
      const p = samplePreview(serialBuffer([[46023.5, 'm/d/yy h:mm'], [46024.75, 'm/d/yy h:mm']]), 'xlsx');
      expect(p.rows).toEqual([['2026-01-01 12:00:00'], ['2026-01-02 18:00:00']]);
      expect(inferColumnType(p.rows.map((r) => r[0])).type).toBe('timestamptz');
    });

    it('returns date-only cells as YYYY-MM-DD and infers a date column', () => {
      const p = samplePreview(serialBuffer([[46023, 'm/d/yy'], [46100, 'dd.mm.yyyy']]), 'xlsx');
      expect(p.rows).toEqual([['2026-01-01'], ['2026-03-19']]);
      expect(inferColumnType(p.rows.map((r) => r[0])).type).toBe('date');
    });

    it('gives a mixed date and date-time column one consistent timestamp shape', () => {
      const p = samplePreview(serialBuffer([[46023, 'm/d/yy'], [46023.5, 'm/d/yy h:mm']]), 'xlsx');
      expect(p.rows).toEqual([['2026-01-01 00:00:00'], ['2026-01-01 12:00:00']]);
      expect(inferColumnType(p.rows.map((r) => r[0])).type).toBe('timestamptz');
    });

    it('does not depend on the server time zone', () => {
      const before = process.env.TZ;
      try {
        for (const tz of ['UTC', 'Europe/Istanbul', 'America/New_York', 'Pacific/Auckland']) {
          process.env.TZ = tz;
          const p = samplePreview(serialBuffer([[46023.5, 'm/d/yy h:mm']]), 'xlsx');
          expect(p.rows).toEqual([['2026-01-01 12:00:00']]);
        }
      } finally {
        if (before === undefined) delete process.env.TZ;
        else process.env.TZ = before;
      }
    });

    it('reads the 1904 date system', () => {
      // 1904 serial 0 = 1904-01-01.
      const p = samplePreview(serialBuffer([[0, 'yyyy-mm-dd'], [43000.5, 'yyyy-mm-dd hh:mm']], true), 'xlsx');
      expect(p.rows[0]).toEqual(['1904-01-01 00:00:00']);
      expect(p.rows[1]).toEqual(['2021-09-23 12:00:00']);
    });

    it('leaves numbers, text and booleans alone', () => {
      const p = samplePreview(xlsxBuffer([['n', 's', 'b'], [1234.5, 'abc', true]]), 'xlsx');
      expect(p.rows).toEqual([[1234.5, 'abc', true]]);
    });

    it('streams the same ISO text for the import itself', async () => {
      const seen: unknown[][] = [];
      await streamRows(
        serialBuffer([[46023.5, 'm/d/yy h:mm'], [46024, 'm/d/yy h:mm']]),
        'xlsx',
        async (_h, rows) => {
          seen.push(...rows);
        },
        { chunkSize: 10 },
      );
      expect(seen).toEqual([['2026-01-01 12:00:00'], ['2026-01-02 00:00:00']]);
    });
  });

  describe('JSON', () => {
    it('detects .json, .ndjson and .jsonl files', () => {
      expect(detectFormat('data.json')).toBe('json');
      expect(detectFormat('data.ndjson')).toBe('json');
      expect(detectFormat('data.jsonl')).toBe('json');
      expect(detectFormat('data.csv')).toBe('csv');
    });

    it('reads an array of objects, taking every key as a column', () => {
      const out = parseJsonRecords(
        JSON.stringify([
          { id: 1, ad: 'Ayşe', tags: ['a'] },
          { id: 2, city: 'İzmir', ad: null },
        ]),
        true,
      );
      expect(out.headers).toEqual(['id', 'ad', 'tags', 'city']);
      expect(out.rows).toEqual([
        [1, 'Ayşe', '["a"]', null],
        [2, null, null, 'İzmir'],
      ]);
    });

    it('reads newline-delimited JSON and a wrapped array', () => {
      expect(parseJsonRecords('{"a":1}\n{"a":2}\n', true).rows).toEqual([[1], [2]]);
      expect(parseJsonRecords('{"data":[{"a":1}]}', true).rows).toEqual([[1]]);
    });

    it('explains a JSON syntax error instead of crashing', () => {
      expect(() => parseJsonRecords('[{"a":1},', true)).toThrow(ImportFileError);
    });

    it('streams JSON rows in chunks', async () => {
      const records = Array.from({ length: 7 }, (_, i) => ({ n: i }));
      const seen: unknown[][] = [];
      const res = await streamRows(
        Buffer.from(JSON.stringify(records)),
        'json',
        async (headers, rows) => {
          expect(headers).toEqual(['n']);
          seen.push(...rows);
        },
        { chunkSize: 3 },
      );
      expect(res.totalRows).toBe(7);
      expect(seen).toHaveLength(7);
    });
  });

  it('streams a Windows-1254 CSV with decoded values', async () => {
    const body = Buffer.concat([
      Buffer.from('ad\n'),
      Buffer.from([0xdd, 0x73, 0x74, 0x61, 0x6e, 0x62, 0x75, 0x6c, 0x0a]),
    ]);
    const seen: unknown[][] = [];
    const res = await streamRows(body, 'csv', async (_h, rows) => {
      seen.push(...rows);
    });
    expect(res.encoding).toBe('windows-1254');
    expect(seen).toEqual([['İstanbul']]);
  });
});

describe('columns and numbers arrive as they are in the file', () => {
  const read = async (text: string, format: 'csv' | 'json', firstRowIsHeader = true) => {
    const out: Array<{ headers: string[]; rows: unknown[][] }> = [];
    await streamRows(Buffer.from(text), format, async (headers, rows) => void out.push({ headers, rows }), { firstRowIsHeader });
    return out;
  };

  it('names repeated and blank headers apart, the same way in the preview and the import', async () => {
    const csv = 'Name,,Name,Name (2)\n1,2,3,4\n';
    const headers = ['Name', 'column_2', 'Name (3)', 'Name (2)'];
    expect(samplePreview(Buffer.from(csv), 'csv').headers).toEqual(headers);
    expect((await read(csv, 'csv'))[0].headers).toEqual(headers);
  });

  it('without a header row reads the cells past a short first row', async () => {
    expect(await read('1\n2,b,c\n', 'csv', false)).toEqual([
      { headers: ['column_1', 'column_2', 'column_3'], rows: [['1'], ['2', 'b', 'c']] },
    ]);
  });

  it('keeps every digit of a JSON number', async () => {
    const json = '[{"id":9007199254740993,"n":1.5,"o":{"x":12345678901234567890,"y":[1]}}]';
    const row = ['9007199254740993', 1.5, '{"x":12345678901234567890,"y":[1]}'];
    expect((await read(json, 'json'))[0].rows).toEqual([row]);
    expect((await read('{"id":9007199254740993}\n{"id":1}', 'json'))[0].rows).toEqual([['9007199254740993'], [1]]);
  });
});
