/**
 * Format-aware row reader for CSV, XLSX and JSON imports.
 *
 * Two surfaces:
 *   * `samplePreview(buffer, opts)` — synchronously yield up to N rows for
 *     the wizard's preview step. Used by the inspect endpoint.
 *   * `streamRows(file, onChunk)` — async chunked iteration over the full
 *     file for the import worker. CSV is read and parsed piece by piece, so
 *     its size does not matter; XLSX and JSON cannot be, and are parsed in a
 *     process with a memory limit (document-child.ts).
 *
 * Both return a consistent `{ headers: string[], rows: unknown[][] }` shape
 * so downstream code (type inference, validation, insert) doesn't branch on
 * source format.
 *
 * Text formats are decoded through `decodeText`, which detects the character
 * set: a Windows-1254 CSV saved by Turkish Excel reads correctly instead of
 * turning every Turkish letter into U+FFFD.
 */

// Use a namespace import (not `import Papa from 'papaparse'`) because the
// platform-api tsconfig has `esModuleInterop: false`. With the default-import
// form, TypeScript compiles to `require('papaparse').default`, but Papaparse
// is a CommonJS module whose `module.exports` is the namespace itself — there
// is no `.default`. The result is `Papa === undefined` at runtime and the
// /inspect endpoint 500s with "Cannot read properties of undefined (reading
// 'parse')". The namespace form compiles to `require('papaparse')` which is
// the actual module and gives us `Papa.parse(...)` as expected.
import * as Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { extname, join } from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { parseJsonExact, RawJson } from '../../../common/pg/exact-values';
import {
  decodePieces,
  decodeText,
  detectSourceEncoding,
  looksBinary,
  looksLikeZip,
  type ImportEncoding,
} from './text-decoding';
import { bufferSource, pieces, type RowSource } from './row-source';
import type { DocumentMessage } from './document-child';
import { coded, type CodedError } from '../../../common/errors/coded';

export type FileFormat = 'csv' | 'xlsx' | 'json';

/**
 * A problem with the uploaded file itself (not text, unparseable JSON, …).
 * The service turns it into a 400 with this message.
 */
export class ImportFileError extends Error {
  constructor(readonly refusal: CodedError) {
    super(refusal.message);
  }
}

export interface ParsePreview {
  headers: string[];
  rows: unknown[][];
  /**
   * Total data rows in the file (the header is not counted). Exact when
   * `totalRowsExact`; otherwise extrapolated from the part that was parsed.
   */
  totalRowsApprox: number;
  /** True when the whole input was parsed, so the count is exact. */
  totalRowsExact: boolean;
  format: FileFormat;
  /** Character set the text was read with (text formats only). */
  encoding?: ImportEncoding;
  /** True when the encoding was detected rather than chosen by the user. */
  encodingDetected?: boolean;
  /** Plain-language notes for the wizard: encoding guesses, empty files, … */
  warnings: string[];
}

export interface ParseOptions {
  /** Character set of a text file; 'auto' (default) detects it. */
  encoding?: ImportEncoding | 'auto';
  /** The buffer is only the first slice of a larger object. */
  truncated?: boolean;
}

/** Default sample size for inspect. Tuned for "enough variety to guess types
 *  but small enough to keep inspect cheap on multi-GB files". */
export const DEFAULT_PREVIEW_ROWS = 1000;
/** Worker chunk size — balances pg parameter limit (65535 params per query)
 *  against round-trip overhead. With ~10 columns per row, 500 rows ≈ 5000
 *  params, well under the limit. */
export const WORKER_CHUNK_ROWS = 500;
/** Text up to this size is counted row by row for an exact total in the preview. */
const EXACT_COUNT_MAX_CHARS = 64 * 1024 * 1024;
/** JSON is parsed in one piece, so its size is capped well below the CSV limit. */
export const MAX_JSON_BYTES = 200 * 1024 * 1024;

const ENCODING_LABELS: Record<ImportEncoding, string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 (little-endian)',
  'utf-16be': 'UTF-16 (big-endian)',
  'windows-1254': 'Windows-1254 (Turkish)',
  'windows-1252': 'Windows-1252 (Western European)',
  'iso-8859-9': 'ISO-8859-9 (Turkish)',
};

/**
 * Detect format from filename + mime hint. Returns `null` for unknown.
 * Mime-only detection is unreliable (browsers send `application/vnd.ms-excel`
 * for CSV in some locales), so we trust extension when available.
 */
export function detectFormat(
  filename: string,
  mime?: string,
): FileFormat | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') return 'csv';
  if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsm') return 'xlsx';
  if (ext === 'json' || ext === 'ndjson' || ext === 'jsonl') return 'json';
  if (mime?.includes('csv')) return 'csv';
  if (mime?.includes('json')) return 'json';
  if (mime?.includes('spreadsheet') || mime?.includes('excel')) return 'xlsx';
  return null;
}

/**
 * Synchronous preview reader. Both branches read the full buffer (preview is
 * called on user-bounded uploads, not multi-GB streams).
 */
export function samplePreview(
  buffer: Buffer,
  format: FileFormat,
  maxRows: number = DEFAULT_PREVIEW_ROWS,
  /**
   * When false, row 0 is treated as data and synthetic column names
   * (`column_1`, `column_2`, …) are generated. Use this for CSVs that come
   * out of legacy exports / fixed-width dumps with no header line.
   */
  firstRowIsHeader: boolean = true,
  opts: ParseOptions = {},
): ParsePreview {
  let preview: ParsePreview;
  if (format === 'csv') {
    preview = previewCsv(buffer, maxRows, firstRowIsHeader, opts);
  } else if (format === 'json') {
    preview = previewJson(buffer, maxRows, firstRowIsHeader, opts);
  } else {
    preview = previewXlsx(buffer, maxRows, firstRowIsHeader);
  }
  if (preview.headers.length > 0 && preview.rows.length === 0) {
    preview.warnings.push(
      firstRowIsHeader
        ? 'The file has a header row but no data rows, so nothing would be imported.'
        : 'The file has no data rows, so nothing would be imported.',
    );
  }
  return preview;
}

function syntheticHeaders(count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(`column_${i + 1}`);
  return out;
}

/**
 * The header row as unique names. Columns are mapped by header, so two called "Name" would both
 * read the last one; the second becomes "Name (2)". A blank header is named after its position.
 */
export function headerNames(row: unknown[]): string[] {
  const names = row.map((h, i) => (String(h ?? '').trim() ? String(h) : `column_${i + 1}`));
  const taken = new Set(names);
  const seen = new Set<string>();
  return names.map((base) => {
    let name = base;
    for (let i = 2; seen.has(name) || (name !== base && taken.has(name)); i++) name = `${base} (${i})`;
    seen.add(name);
    return name;
  });
}

/** Without a header row, as many columns as the widest row has: the first row may be a short one. */
const headersFor = (rows: unknown[][]): string[] => syntheticHeaders(rows.reduce((m, r) => Math.max(m, r.length), 0));

/** Refuse a workbook, an image or an archive renamed to a text extension. */
function assertText(head: Buffer, encoding: ImportEncoding | null, kind: 'CSV' | 'JSON'): void {
  if (looksLikeZip(head)) {
    throw new ImportFileError(
      kind === 'CSV'
        ? coded('IMPORT_FILE_PACKED_NOT_CSV', 'This file is a packed document (for example an Excel workbook), not CSV text. Upload it with its .xlsx extension, or save it from Excel as "CSV UTF-8".')
        : coded('IMPORT_FILE_PACKED_NOT_JSON', 'This file is a packed document (for example an Excel workbook), not JSON text. Export the data as JSON text and upload that.'),
    );
  }
  if (encoding && looksBinary(head, encoding)) {
    throw new ImportFileError(
      coded('IMPORT_FILE_BINARY', `This file does not look like ${kind} text (it contains binary data). Check that you picked the right file.`, { format: kind }),
    );
  }
}

function decodeUpload(buffer: Buffer, opts: ParseOptions, kind: 'CSV' | 'JSON') {
  assertText(buffer, null, kind);
  const decoded = decodeText(buffer, opts.encoding ?? 'auto', {
    mayBeTruncated: opts.truncated,
  });
  assertText(buffer, decoded.encoding, kind);
  return decoded;
}

function encodingWarnings(decoded: {
  encoding: ImportEncoding;
  detected: boolean;
  replacementChars: number;
}): string[] {
  const warnings: string[] = [];
  if (decoded.detected && decoded.encoding !== 'utf-8') {
    warnings.push(
      `The file is not UTF-8, so it was read as ${ENCODING_LABELS[decoded.encoding]}. ` +
        'If letters look wrong in the preview, pick the right encoding.',
    );
  }
  if (decoded.replacementChars > 0) {
    warnings.push(
      `${decoded.replacementChars >= 1000 ? 'Over 1,000' : decoded.replacementChars} character(s) could not be read ` +
        `as ${ENCODING_LABELS[decoded.encoding]} and show as "\ufffd". Pick another encoding before importing.`,
    );
  }
  return warnings;
}

function previewCsv(
  buffer: Buffer,
  maxRows: number,
  firstRowIsHeader: boolean,
  opts: ParseOptions,
): ParsePreview {
  const decoded = decodeUpload(buffer, opts, 'CSV');
  const text = decoded.text;
  // `preview: maxRows + 1` so we include the header in the parser's accounting.
  const parsed = Papa.parse<string[]>(text, {
    header: false,
    skipEmptyLines: 'greedy',
    preview: maxRows + 1,
    dynamicTyping: false,
  });

  const base = {
    format: 'csv' as const,
    encoding: decoded.encoding,
    encodingDetected: decoded.detected,
    warnings: encodingWarnings(decoded),
  };

  const allRows = (parsed.data as unknown[][]).filter((r) => Array.isArray(r));
  if (allRows.length === 0) {
    return { ...base, headers: [], rows: [], totalRowsApprox: 0, totalRowsExact: true };
  }

  const dataRowsParsed = allRows.length - (firstRowIsHeader ? 1 : 0);
  // Counting parsed records, not newlines: a quoted field may contain line
  // breaks, and the last line need not end with one. A file held in memory is
  // counted exactly with a second, non-materializing pass; only a range-fetched
  // slice of a larger object is extrapolated by bytes.
  let stoppedEarly = !!parsed.meta.truncated || !!opts.truncated;
  let totalRowsApprox = dataRowsParsed;
  if (stoppedEarly && !opts.truncated && text.length <= EXACT_COUNT_MAX_CHARS) {
    let records = 0;
    Papa.parse<string[]>(text, {
      header: false,
      skipEmptyLines: 'greedy',
      dynamicTyping: false,
      step: () => {
        records++;
      },
    });
    totalRowsApprox = Math.max(0, records - (firstRowIsHeader ? 1 : 0));
    stoppedEarly = false;
  } else if (stoppedEarly) {
    const cursor = parsed.meta.cursor || text.length;
    totalRowsApprox = Math.max(
      dataRowsParsed,
      Math.round(dataRowsParsed * (text.length / Math.max(1, cursor))),
    );
  }

  if (firstRowIsHeader) {
    const headers = headerNames(allRows[0]);
    const rows = allRows.slice(1, maxRows + 1);
    return { ...base, headers, rows, totalRowsApprox, totalRowsExact: !stoppedEarly };
  }
  // No header: every parsed row is data. Synthesize column_1.. column_N from
  // the widest row's length so trailing-empty cells don't truncate the schema.
  const widest = allRows.reduce((m, r) => Math.max(m, (r as unknown[]).length), 0);
  const headers = syntheticHeaders(widest);
  const rows = allRows.slice(0, maxRows) as unknown[][];
  return { ...base, headers, rows, totalRowsApprox, totalRowsExact: !stoppedEarly };
}

/**
 * Turn the date cells of a sheet into ISO text before rows are read.
 *
 * `raw: false` handed back the display text of a cell ("1/1/26": US order, two
 * digit year, time dropped), so the type inferrer saw a text column. SheetJS'
 * own `cellDates` Date objects are shifted by the server's time zone, so the
 * serial number is decoded here instead (no Date involved, no zone drift):
 * date cells become `YYYY-MM-DD`, or `YYYY-MM-DD HH:MM:SS` when any cell of
 * the column carries a time (the whole column then gets the time part so it
 * infers as one timestamp column). A time-only cell becomes `HH:MM:SS`.
 * Numbers and text are left alone (`raw: true` returns real numbers).
 */
function normalizeXlsxDates(sheet: XLSX.WorkSheet, wb: XLSX.WorkBook): void {
  const date1904 = Boolean((wb.Workbook?.WBProps as { date1904?: boolean } | undefined)?.date1904);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  type DateCell = { cell: XLSX.CellObject; date: string | null; time: string | null; col: number };
  const found: DateCell[] = [];
  const colHasTime = new Set<number>();
  for (const key of Object.keys(sheet)) {
    if (key.startsWith('!')) continue;
    const cell = sheet[key] as XLSX.CellObject;
    if (!cell || cell.t !== 'n' || typeof cell.v !== 'number' || typeof cell.z !== 'string') continue;
    const fmt = cell.z;
    if (!XLSX.SSF.is_date(fmt)) continue;
    const parsed = XLSX.SSF.parse_date_code(cell.v, { date1904 }) as
      | { y: number; m: number; d: number; H: number; M: number; S: number }
      | null;
    if (!parsed) continue;
    // A value below 1 in the 1900 system has no calendar day; in the 1904
    // system it is a day only when the format shows one.
    const showsDay = /[ymd]/i.test(fmt.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
    const timeOnly = cell.v >= 0 && cell.v < 1 && (!date1904 || !showsDay);
    const hasTime = parsed.H !== 0 || parsed.M !== 0 || parsed.S !== 0;
    const col = XLSX.utils.decode_cell(key).c;
    const date = timeOnly
      ? null
      : `${String(parsed.y).padStart(4, '0')}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
    const time = hasTime || timeOnly ? `${pad2(parsed.H)}:${pad2(parsed.M)}:${pad2(parsed.S)}` : null;
    if (date && time) colHasTime.add(col);
    found.push({ cell, date, time, col });
  }
  for (const { cell, date, time, col } of found) {
    const text = date
      ? time
        ? `${date} ${time}`
        : colHasTime.has(col)
          ? `${date} 00:00:00`
          : date
      : (time as string);
    cell.t = 's';
    cell.v = text;
    delete cell.w;
    // The date format goes too: with it, sheet_to_json reads the text as a serial number again.
    delete cell.z;
  }
}

function previewXlsx(
  buffer: Buffer,
  maxRows: number,
  firstRowIsHeader: boolean,
): ParsePreview {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buffer, { type: 'buffer', cellNF: true, sheetRows: maxRows + 1 });
  } catch (err: any) {
    throw new ImportFileError(
      coded('IMPORT_FILE_SPREADSHEET', `This spreadsheet could not be opened: ${err?.message ?? 'unknown error'}.`, { reason: String(err?.message ?? 'unknown error') }),
    );
  }
  const empty: ParsePreview = {
    headers: [],
    rows: [],
    totalRowsApprox: 0,
    totalRowsExact: true,
    format: 'xlsx',
    warnings: [],
  };
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return empty;
  const sheet = wb.Sheets[sheetName];
  normalizeXlsxDates(sheet, wb);

  // header:1 returns array-of-arrays, including the header row at index 0.
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: null,
    blankrows: false,
  });

  if (aoa.length === 0) return empty;
  let headers: string[];
  let rows: unknown[][];
  if (firstRowIsHeader) {
    headers = headerNames(aoa[0]);
    rows = aoa.slice(1, maxRows + 1);
  } else {
    const widest = aoa.reduce((m, r) => Math.max(m, (r as unknown[]).length), 0);
    headers = syntheticHeaders(widest);
    rows = aoa.slice(0, maxRows);
  }

  // `sheetRows` trims `!ref` to the rows it read; the sheet's real extent is
  // kept in `!fullref`. (Re-reading with sheetRows: 1 — the old approach —
  // trimmed it to a single row, so every workbook previewed as "0 rows".)
  // SheetJS only sets `!fullref` when sheetRows actually cut rows off.
  const fullRef = sheet['!fullref'] as string | undefined;
  const readAll = !fullRef;
  let totalRowsApprox = rows.length;
  if (fullRef) {
    const range = XLSX.utils.decode_range(fullRef);
    totalRowsApprox = Math.max(
      rows.length,
      range.e.r - range.s.r + 1 - (firstRowIsHeader ? 1 : 0),
    );
  }
  return {
    headers,
    rows,
    totalRowsApprox,
    totalRowsExact: readAll,
    format: 'xlsx',
    warnings: [],
  };
}

/**
 * Turn a JSON document into header + rows. Accepts an array of objects, an
 * array of arrays (spreadsheet-like), an object wrapping one such array, or
 * newline-delimited JSON (one object per line). Nested objects/arrays become
 * JSON text so they infer as jsonb.
 */
export function parseJsonRecords(
  text: string,
  firstRowIsHeader: boolean,
): { headers: string[]; rows: unknown[][] } {
  const trimmed = text.trim();
  if (!trimmed) return { headers: [], rows: [] };

  let records: unknown[];
  try {
    const doc = parseJsonExact(trimmed);
    if (Array.isArray(doc)) {
      records = doc;
    } else if (doc && typeof doc === 'object' && !RawJson.isRawJSON(doc)) {
      // { "data": [ ... ] } — use the single array-valued property when there is exactly one.
      const arrays = Object.values(doc as Record<string, unknown>).filter(Array.isArray);
      records = arrays.length === 1 ? (arrays[0] as unknown[]) : [doc];
    } else {
      throw new ImportFileError(coded('IMPORT_FILE_JSON_VALUE', 'The JSON file holds a single value, not records.'));
    }
  } catch (err) {
    if (err instanceof ImportFileError) throw err;
    // Not one JSON document — try newline-delimited JSON.
    records = [];
    const lines = trimmed.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        records.push(parseJsonExact(line));
      } catch (lineErr: any) {
        throw new ImportFileError(
          coded(
            'IMPORT_FILE_JSON_LINE',
            `The JSON file could not be parsed (line ${i + 1}: ${lineErr?.message ?? 'syntax error'}). Expected an array of objects, or one JSON object per line.`,
            { line: i + 1, reason: String(lineErr?.message ?? 'syntax error') },
          ),
        );
      }
    }
  }

  const toCell = (v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
    if (RawJson.isRawJSON(v)) return v.rawJSON;
    return JSON.stringify(v);
  };

  if (records.length > 0 && records.every((r) => Array.isArray(r))) {
    const arrays = records as unknown[][];
    if (firstRowIsHeader) {
      return {
        headers: headerNames(arrays[0] ?? []),
        rows: arrays.slice(1).map((r) => r.map(toCell)),
      };
    }
    const widest = arrays.reduce((m, r) => Math.max(m, r.length), 0);
    return { headers: syntheticHeaders(widest), rows: arrays.map((r) => r.map(toCell)) };
  }

  // Objects: the header is every key seen, in first-appearance order.
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      throw new ImportFileError(
        coded('IMPORT_FILE_JSON_RECORDS', 'Every record in the JSON file must be an object (or every record an array).'),
      );
    }
    for (const key of Object.keys(r as Record<string, unknown>)) {
      if (!seen.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }
  const rows = records.map((r) => headers.map((h) => toCell((r as Record<string, unknown>)[h])));
  return { headers, rows };
}

/** An Excel file this large cannot be opened in the memory there is: its rows take many times its size. */
export const MAX_XLSX_BYTES = 200 * 1024 * 1024;

/** Excel and JSON are read in one piece, so they are refused by size before anything is fetched. */
export function assertDocumentSize(format: FileFormat, bytes: number): void {
  if (format === 'csv') return;
  const max = format === 'json' ? MAX_JSON_BYTES : MAX_XLSX_BYTES;
  if (bytes > max) {
    throw new ImportFileError(
      coded(
        'IMPORT_FILE_OVER_LIMIT',
        `${format === 'json' ? 'JSON' : 'Excel'} files are limited to ${Math.round(max / 1024 / 1024)} MB. Split the file, or convert it to CSV for larger imports.`,
        { format: format === 'json' ? 'JSON' : 'Excel', max: Math.round(max / 1024 / 1024) },
      ),
    );
  }
}

function decodeJson(buffer: Buffer, opts: ParseOptions) {
  assertDocumentSize('json', buffer.length);
  return decodeUpload(buffer, opts, 'JSON');
}

function previewJson(
  buffer: Buffer,
  maxRows: number,
  firstRowIsHeader: boolean,
  opts: ParseOptions,
): ParsePreview {
  const decoded = decodeJson(buffer, opts);
  const { headers, rows } = parseJsonRecords(decoded.text, firstRowIsHeader);
  return {
    headers,
    rows: rows.slice(0, maxRows),
    totalRowsApprox: rows.length,
    totalRowsExact: true,
    format: 'json',
    encoding: decoded.encoding,
    encodingDetected: decoded.detected,
    warnings: encodingWarnings(decoded),
  };
}

/**
 * Async row stream. The callback receives chunks of up to `chunkSize` rows; the next chunk is read
 * only when it has returned. Returns when the file is fully consumed.
 */
export async function streamRows(
  file: Buffer | RowSource,
  format: FileFormat,
  onChunk: (headers: string[], rows: unknown[][]) => Promise<void>,
  opts: { chunkSize?: number; firstRowIsHeader?: boolean; encoding?: ImportEncoding | 'auto'; pieceBytes?: number } = {},
): Promise<{ totalRows: number; encoding?: ImportEncoding }> {
  const source = Buffer.isBuffer(file) ? bufferSource(file) : file;
  const chunkSize = opts.chunkSize ?? WORKER_CHUNK_ROWS;
  const firstRowIsHeader = opts.firstRowIsHeader ?? true;
  const encoding = opts.encoding ?? 'auto';
  return format === 'csv'
    ? streamRowsCsv(source, onChunk, chunkSize, firstRowIsHeader, encoding, opts.pieceBytes)
    : streamRowsDocument(source, format, onChunk, chunkSize, firstRowIsHeader, encoding);
}

/** One CSV row may be this long; a longer one is a quote that is never closed. */
const MAX_ROW_CHARS = 128 * 1024 * 1024;

/**
 * CSV text in pieces → the complete rows of each piece, without blank lines (as `skipEmptyLines:
 * 'greedy'` leaves them out). Papaparse's own streaming splits all remaining text again at every
 * pause, so its time grows with the square of the file; here each piece is parsed once.
 */
async function* csvRows(texts: AsyncIterable<string>): AsyncGenerator<string[][]> {
  let parser: { parse(input: string, baseIndex: number, ignoreLastRow: boolean): Papa.ParseResult<string[]> } | null = null;
  let text = '';
  let wanted = 0;
  const parse = (last: boolean): string[][] => {
    if (!parser) {
      const { delimiter, linebreak } = Papa.parse(text, { preview: 1, skipEmptyLines: 'greedy' }).meta;
      parser = new Papa.Parser({ delimiter, newline: linebreak as '\n' });
    }
    const { data, meta } = parser.parse(text, 0, !last);
    text = last ? '' : text.slice(meta.cursor);
    return data.filter((row) => row.join('').trim() !== '');
  };
  for await (const piece of texts) {
    text += piece;
    if (text.length < wanted && text.length <= MAX_ROW_CHARS) continue;
    const rows = parse(false);
    if (text.length > MAX_ROW_CHARS) {
      throw new ImportFileError(
        coded(
          'IMPORT_FILE_QUOTE_OPEN',
          `A quoted value that starts with ${JSON.stringify(text.slice(0, 40))} is never closed, so the rest of the file reads as one row. Check the quotation marks at that place.`,
          { start: JSON.stringify(text.slice(0, 40)) },
        ),
      );
    }
    // A row that is still open is looked at again only when the text has doubled.
    wanted = rows.length > 0 ? 0 : text.length * 2;
    if (rows.length > 0) yield rows;
  }
  if (text) {
    const rows = parse(true);
    if (rows.length > 0) yield rows;
  }
}

async function streamRowsCsv(
  source: RowSource,
  onChunk: (headers: string[], rows: unknown[][]) => Promise<void>,
  chunkSize: number,
  firstRowIsHeader: boolean,
  requested: ImportEncoding | 'auto',
  pieceBytes?: number,
): Promise<{ totalRows: number; encoding: ImportEncoding }> {
  assertText(await source.read(0, Math.min(4, source.size)), null, 'CSV');
  const { encoding, bomLength, head } = await detectSourceEncoding(source, requested);
  assertText(head, encoding, 'CSV');

  let headers: string[] | null = null;
  let batch: unknown[][] = [];
  let totalRows = 0;
  const flush = async () => {
    const rows = batch;
    batch = [];
    await onChunk(firstRowIsHeader ? headers! : headersFor(rows), rows);
  };
  // Parse problems do not stop the file: the worker validates and reports per row.
  for await (const rows of csvRows(decodePieces(source, encoding, bomLength, pieceBytes))) {
    for (const row of rows) {
      if (firstRowIsHeader && headers === null) {
        headers = headerNames(row);
        continue;
      }
      batch.push(row);
      totalRows++;
      if (batch.length >= chunkSize) await flush();
    }
  }
  if (batch.length > 0) await flush();
  return { totalRows, encoding };
}

/** What document-child.ts is started with. */
export interface DocumentRequest {
  /** Bytes that will come on standard input. */
  size: number;
  format: 'xlsx' | 'json';
  firstRowIsHeader: boolean;
  encoding: ImportEncoding | 'auto';
  chunkSize: number;
}

/** Heap of the process that parses an Excel or JSON file; the API's own memory is not part of it. */
const documentHeapMb = () => Number(process.env.DATA_IMPORT_DOCUMENT_HEAP_MB) || 1024;

function startDocumentChild(request: DocumentRequest): ChildProcess {
  const ext = extname(__filename); // .js in the build, .ts under the test runner
  const env: NodeJS.ProcessEnv = {};
  // Nothing else: no secrets, and no NODE_OPTIONS with the API's own memory limit.
  for (const k of ['PATH', 'NODE_ENV', 'TZ']) if (process.env[k] !== undefined) env[k] = process.env[k];
  return fork(join(__dirname, `document-child${ext}`), [JSON.stringify(request)], {
    env,
    execArgv: [`--max-old-space-size=${documentHeapMb()}`, ...(ext === '.ts' ? ['-r', 'ts-node/register/transpile-only'] : [])],
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    serialization: 'advanced', // dates and undefined arrive as they are
  });
}

async function streamRowsDocument(
  source: RowSource,
  format: 'xlsx' | 'json',
  onChunk: (headers: string[], rows: unknown[][]) => Promise<void>,
  chunkSize: number,
  firstRowIsHeader: boolean,
  encoding: ImportEncoding | 'auto',
): Promise<{ totalRows: number; encoding?: ImportEncoding }> {
  assertDocumentSize(format, source.size);
  const child = startDocumentChild({ size: source.size, format, firstRowIsHeader, encoding, chunkSize });
  // A process that is being stopped may still report something; nobody waits for it then.
  child.on('error', () => undefined);
  const exited = new Promise<void>((resolve) => void child.once('exit', () => resolve()).once('error', () => resolve()));
  const answer = () =>
    new Promise<DocumentMessage>((resolve, reject) => {
      const onMessage = (m: DocumentMessage) => {
        settle();
        if (m.kind !== 'error') resolve(m);
        else reject(m.fileProblem ? new ImportFileError(coded(m.code ?? 'IMPORT_FILE_UNREADABLE', m.message, m.details)) : new Error(m.message));
      };
      const onError = (err: Error) => {
        settle();
        reject(err);
      };
      const onExit = (code: number | null, signal: string | null) => {
        settle();
        // Node ends itself with SIGABRT at its heap limit; the system uses SIGKILL.
        reject(
          signal === 'SIGABRT' || signal === 'SIGKILL'
            ? new ImportFileError(
                format === 'xlsx'
                  ? coded('IMPORT_FILE_SPREADSHEET_TOO_BIG', 'This spreadsheet is too large to be read in one piece. Save it as CSV and import that: CSV files are read piece by piece and may be much larger.')
                  : coded('IMPORT_FILE_JSON_TOO_BIG', 'This JSON file is too large to be read in one piece. Save it as CSV and import that: CSV files are read piece by piece and may be much larger.'),
              )
            : new Error(`The file reader stopped unexpectedly (${signal ?? `exit code ${code}`}).`),
        );
      };
      const settle = () => void child.off('message', onMessage).off('error', onError).off('exit', onExit);
      child.on('message', onMessage).on('error', onError).on('exit', onExit);
    });

  let readError: unknown;
  const file = async function* () {
    try {
      yield* pieces(source);
    } catch (err) {
      readError = err ?? new Error('The import file could not be read.');
      throw err;
    }
  };
  try {
    const first = answer();
    // A storage failure ends the process, which ends the wait below; a process that ended says why itself.
    pipeline(file, child.stdin!).catch(() => readError && child.kill('SIGKILL'));
    const ready = await first.catch((err) => {
      throw readError ?? err;
    });
    if (ready.kind !== 'ready') throw new Error('The file reader answered out of order.');
    for (let sent = 0; sent < ready.total; sent += chunkSize) {
      const next = answer();
      child.send('next', () => undefined); // a failed send is a process that ended: `next` rejects
      const m = await next;
      if (m.kind !== 'rows') throw new Error('The file reader answered out of order.');
      await onChunk(ready.headers, m.rows);
    }
    return { totalRows: ready.total, encoding: ready.encoding as ImportEncoding | undefined };
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
}

/** Every row of an Excel or JSON file. Runs in document-child.ts. */
export function readDocument(
  buffer: Buffer,
  format: 'xlsx' | 'json',
  firstRowIsHeader: boolean,
  encoding: ImportEncoding | 'auto',
): { headers: string[]; rows: unknown[][]; encoding?: ImportEncoding } {
  if (format === 'json') {
    const decoded = decodeJson(buffer, { encoding });
    return { ...parseJsonRecords(decoded.text, firstRowIsHeader), encoding: decoded.encoding };
  }
  const wb = XLSX.read(buffer, { type: 'buffer', cellNF: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return { headers: [], rows: [] };
  const sheet = wb.Sheets[sheetName];
  normalizeXlsxDates(sheet, wb);
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: null,
    blankrows: false,
  });
  if (aoa.length === 0) return { headers: [], rows: [] };
  if (firstRowIsHeader) return { headers: headerNames(aoa[0]), rows: aoa.slice(1) };
  return { headers: headersFor(aoa), rows: aoa };
}
