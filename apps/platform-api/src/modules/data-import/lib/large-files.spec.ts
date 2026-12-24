/**
 * Imports of files that do not fit in memory: CSV is read piece by piece, Excel and JSON are
 * parsed in a process with a memory limit. Both must give exactly the rows a whole read gives.
 */
import * as Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { assertDocumentSize, ImportFileError, streamRows } from './file-parser';
import { bufferSource, FIRST_PIECE_BYTES, type RowSource } from './row-source';
import { decodePieces, decodeText, detectSourceEncoding, type ImportEncoding } from './text-decoding';

/** Serves at most `max` bytes per read, so every boundary falls inside characters, quotes and line ends. */
const choppy = (buf: Buffer, max: number): RowSource => ({
  size: buf.length,
  read: async (offset, length) => buf.subarray(offset, offset + Math.min(length, max)),
});

const collect = async (source: Buffer | RowSource, opts: Parameters<typeof streamRows>[3] = {}, format: 'csv' | 'json' | 'xlsx' = 'csv') => {
  const rows: unknown[][] = [];
  let headers: string[] = [];
  const sizes: number[] = [];
  const res = await streamRows(source, format, async (h, r) => {
    headers = h;
    sizes.push(r.length);
    rows.push(...r);
  }, opts);
  return { headers, rows, sizes, ...res };
};

describe('CSV read piece by piece', () => {
  const text =
    'ad,not,tutar\r\n' +
    Array.from({ length: 1700 }, (_, i) =>
      [`Ğüneş ${i} 😀`, i % 3 ? `"satır ""${i}""\r\nikinci, satır"` : `düz ${i}`, `${i},5`.replace(',', '.')].join(','),
    ).join('\r\n') +
    '\r\n\r\n';
  const whole = (Papa.parse(text, { skipEmptyLines: 'greedy' }).data as string[][]).slice(1);

  it.each([1, 2, 3, 7, 64, 1000, 5000])('gives the same rows with pieces of %i bytes', async (max) => {
    const out = await collect(Buffer.from(text), { chunkSize: 500, pieceBytes: max });
    expect(out.headers).toEqual(['ad', 'not', 'tutar']);
    expect(out.rows).toEqual(whole);
    expect(out.totalRows).toBe(1700);
    expect(out.sizes).toEqual([500, 500, 500, 200]);
    // the pieces after the first really are that small
    expect(Buffer.byteLength(text)).toBeGreaterThan(FIRST_PIECE_BYTES + 5000);
  });

  it('decodes every character set as the whole-file reader does', async () => {
    const turkish = 'şehir;ölçü 😀\nİstanbul;ğüşıöç\n'.repeat(2200);
    const le = Buffer.from(turkish, 'utf16le');
    const be = Buffer.from(le).swap16();
    const single = Buffer.concat(Array.from({ length: 8300 }, () => Buffer.from([0xfe, 0x3b, 0xdd, 0x0a, 0xf0, 0x3b, 0xfd, 0x0a])));
    const cases: Array<[Buffer, ImportEncoding | 'auto']> = [
      [Buffer.from(turkish), 'auto'],
      [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(turkish)]), 'auto'],
      [Buffer.concat([Buffer.from([0xff, 0xfe]), le]), 'auto'],
      [Buffer.concat([Buffer.from([0xfe, 0xff]), be]), 'auto'],
      [be, 'utf-16be'],
      [single, 'auto'],
      [single, 'iso-8859-9'],
      [single, 'windows-1252'],
      [Buffer.concat([Buffer.from('a\n'), Buffer.from([0xc4])]), 'utf-8'],
    ];
    for (const [buf, asked] of cases) {
      const expected = decodeText(buf, asked);
      const src = bufferSource(buf);
      const d = await detectSourceEncoding(src, asked);
      expect(d.encoding).toBe(expected.encoding);
      for (const max of [1, 3, 5]) {
        let got = '';
        for await (const t of decodePieces(src, d.encoding, d.bomLength, max)) got += t;
        expect(got === expected.text).toBe(true);
      }
    }
  });

  it('a character that is not UTF-8 far down the file still decides the character set', async () => {
    const buf = Buffer.concat([Buffer.from(`ad\n${'x\n'.repeat(60_000)}`), Buffer.from([0xdd, 0x0a])]);
    const out = await collect(buf);
    expect(out.encoding).toBe('windows-1254');
    expect(out.rows[out.rows.length - 1]).toEqual(['İ']);
  });

  it('reads on only when the rows so far are written', async () => {
    const piece = 1024 * 1024;
    const line = Buffer.from(`${'v'.repeat(1022)}\n`);
    const buf = Buffer.concat([Buffer.from('h\n'), ...Array.from({ length: 40 * 1024 }, () => line)]);
    let furthest = 0;
    let detecting = true;
    const src: RowSource = {
      size: buf.length,
      read: async (o, l) => {
        const b = buf.subarray(o, o + Math.min(l, piece));
        if (!detecting) furthest = Math.max(furthest, o + b.length);
        return b;
      },
    };
    let done = 0;
    let ahead = 0;
    await streamRows(src, 'csv', async (_h, rows) => {
      detecting = false;
      await new Promise((r) => setImmediate(r));
      done += rows.length * 1023;
      ahead = Math.max(ahead, furthest - done);
    }, { chunkSize: 500, encoding: 'utf-8' });
    expect(done).toBeGreaterThan(40 * 1000 * 1000);
    // Far less than the 42 MB file: a few pieces in the pipe, never all of it.
    expect(ahead).toBeLessThan(3 * piece);
  });

  it('takes time in proportion to the rows, not to their square', async () => {
    const started = Date.now();
    const out = await collect(Buffer.from(`h\n${'1\n'.repeat(400_000)}`));
    expect(out.totalRows).toBe(400_000);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('reads files with stray quotes, mixed line ends and blank lines as a whole parse does', async () => {
    let seed = 7; const r = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const bits = ['a', '"', '""', ',', ';', '\n', '\r\n', ' ', 'ş', '😀', '"q"', '\t', 'bc', '1'];
    for (let k = 0; k < 40; k++) {
      let t = 'h1,h2\n' + 'x,y\n'.repeat(r(3) * 6000 + 17000); // past the first piece
      const n = r(300); for (let i = 0; i < n; i++) t += bits[r(bits.length)];
      const whole = Papa.parse<string[]>(t, { skipEmptyLines: 'greedy' }).data;
      const got: unknown[][] = [];
      await streamRows(Buffer.from(t), 'csv', async (_h, rows) => void got.push(...rows), { firstRowIsHeader: false, pieceBytes: 1 + r(60) });
      expect(got.length).toBe(whole.length);
      expect(got.slice(-320)).toEqual(whole.slice(-320));
    }
  });

  it('puts a long quoted value back together, and names one that never ends', async () => {
    const long = 'satır "x"\n'.repeat(30_000);
    const csv = `a,b\n1,"${long.replace(/"/g, '""')}"\n2,z\n`;
    expect((await collect(Buffer.from(csv), { pieceBytes: 1000 })).rows).toEqual([['1', long], ['2', 'z']]);
    const open = Buffer.from(`a\n"start${'x\n'.repeat(66 * 1024 * 1024)}`, 'latin1');
    await expect(collect(open, { encoding: 'windows-1252' })).rejects.toThrow(/"\\"startx.*never closed/s);
  });

  it('stops at the first failure and passes on a storage error', async () => {
    const buf = Buffer.from(`h\n${'1\n'.repeat(50)}`);
    let calls = 0;
    await expect(streamRows(buf, 'csv', async () => { calls++; throw new Error('table gone'); }, { chunkSize: 10 })).rejects.toThrow('table gone');
    expect(calls).toBe(1);
    const broken: RowSource = { size: 1e6, read: async (o, l) => { if (o > 0) throw new Error('storage down'); return Buffer.from('a\n'.repeat(l / 2)); } };
    await expect(streamRows(broken, 'csv', async () => undefined, { encoding: 'utf-8', pieceBytes: 1000 })).rejects.toThrow('storage down');
    await expect(streamRows(broken, 'csv', async () => undefined, { pieceBytes: 1000 })).rejects.toThrow('storage down');
    const short: RowSource = { size: 100, read: async (o) => (o ? Buffer.alloc(0) : Buffer.from('a\n1\n')) };
    await expect(streamRows(short, 'csv', async () => undefined, { encoding: 'utf-8' })).rejects.toThrow(/ended earlier/);
  });

  it('refuses a workbook, an image and an empty file as before', async () => {
    await expect(collect(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]))).rejects.toThrow(ImportFileError);
    await expect(collect(Buffer.from([1, 0, 2, 0, 3, 3, 3, 3, 3, 9]))).rejects.toThrow(/binary data/);
    expect(await collect(Buffer.alloc(0))).toMatchObject({ rows: [], totalRows: 0 });
  });
});

describe('Excel and JSON in a process of their own', () => {
  jest.setTimeout(60_000);

  it('a storage read of any size gives the whole file, and a storage failure is passed on', async () => {
    const json = Buffer.from(JSON.stringify(Array.from({ length: 9000 }, (_, i) => ({ a: i, b: `ş${i}` }))));
    expect((await collect(choppy(json, 9000), {}, 'json')).totalRows).toBe(9000);
    const gone: RowSource = { size: json.length, read: async (at, n) => { if (at) throw new Error('storage gone'); return json.subarray(at, Math.min(n, 5000)); } };
    await expect(collect(gone, {}, 'json')).rejects.toThrow('storage gone');
    await expect(collect({ size: json.length + 5, read: async (at, n) => json.subarray(at, at + n) }, {}, 'json')).rejects.toThrow('ended earlier');
  });

  it('gives an Excel file in batches, with its headers', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a', 'b'], ...Array.from({ length: 25 }, (_, i) => [i, `ş${i}`])]), 's');
    const out = await collect(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { chunkSize: 10 }, 'xlsx');
    expect(out.headers).toEqual(['a', 'b']);
    expect(out.sizes).toEqual([10, 10, 5]);
    expect(out.rows[24]).toEqual([24, 'ş24']);
  });

  it('a broken file is a problem of the file, a failing table one of the import', async () => {
    await expect(collect(Buffer.from('[{"a":1},'), {}, 'json')).rejects.toThrow(ImportFileError);
    await expect(streamRows(Buffer.from('[{"a":1}]'), 'json', async () => { throw new Error('table gone'); })).rejects.toThrow('table gone');
  });

  it('refuses a document that is too large before reading any of it; CSV has no such limit', async () => {
    const read = jest.fn();
    await expect(streamRows({ size: 201 * 1024 * 1024, read }, 'xlsx', async () => undefined)).rejects.toThrow(/limited to 200 MB.*CSV/);
    await expect(streamRows({ size: 201 * 1024 * 1024, read }, 'json', async () => undefined)).rejects.toThrow(/limited to 200 MB/);
    expect(read).not.toHaveBeenCalled();
    expect(() => assertDocumentSize('csv', 5e9)).not.toThrow();
  });

  it('a file that needs more memory than the process has ends in advice, not in a crash', async () => {
    // 90 MB of small records become several hundred MB of objects... far above a 48 MB heap.
    const json = Buffer.from(`[${'{"a":1,"b":"x"},'.repeat(1_500_000)}{"a":1}]`);
    // The API is started with a limit of its own (NODE_OPTIONS), which must not replace the reader's.
    const options = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = '--max-old-space-size=4096';
    process.env.DATA_IMPORT_DOCUMENT_HEAP_MB = '48';
    try {
      await expect(collect(json, {}, 'json')).rejects.toThrow(/too large to be read in one piece.*CSV/s);
    } finally {
      delete process.env.DATA_IMPORT_DOCUMENT_HEAP_MB;
      if (options === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = options;
    }
  });
});
