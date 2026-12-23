/**
 * Which row of a sheet holds the column headers (#323).
 *
 * A common Excel layout puts a title line (and often a blank line) above the table:
 * "Checks — every question both sides are scored on, 3 Dec 2026", then the real header
 * row. Taking row 0 made the title the only column and lost every real one. The header
 * is the first row, among the first few, that fills at least half of the widest row's
 * cells (and at least two when the table has two or more columns).
 */
const LOOKAHEAD = 10;

function filled(row: unknown[] | undefined): number {
  if (!Array.isArray(row)) return 0;
  return row.filter((c) => c !== null && c !== undefined && String(c).trim() !== '').length;
}

export function detectHeaderRow(rows: unknown[][]): number {
  const head = rows.slice(0, LOOKAHEAD);
  const widest = Math.max(0, ...rows.slice(0, LOOKAHEAD * 5).map(filled));
  if (widest <= 1) return 0;
  const need = Math.max(2, Math.ceil(widest / 2));
  const idx = head.findIndex((r) => filled(r) >= need);
  return idx < 0 ? 0 : idx;
}

/** Headers and data rows of a sheet read with `header: 1`; `capped` when rows were left out; `total` is every data row the sheet holds. */
export function splitSheet(rows: unknown[][], maxRows: number): { headers: string[]; rows: unknown[][]; capped: boolean; total: number } {
  const at = detectHeaderRow(rows);
  // Array.from, not map: a blank header cell is a hole in the row XLSX returns, and map
  // keeps holes, which JSON then sends as null and the import could not match (#112).
  const headers = Array.from((rows[at] ?? []) as unknown[], (h) => String(h ?? '').trim());
  const body = rows.slice(at + 1).filter((r) => filled(r) > 0);
  return { headers, rows: body.slice(0, maxRows), capped: body.length > maxRows, total: body.length };
}

/** Sheet to App reads only .xlsx, .xls and .csv; anything else must be refused out loud (#301). */
export function isSheetFileName(name: string): boolean {
  return /\.(xlsx|xls|csv)$/i.test(name.trim());
}

export const SHEET_FILE_ERROR = 'Only .xlsx, .xls and .csv files can be imported.';

/** What a parse saw in one sheet: every data row it holds, and how many were kept. */
export interface SheetCount {
  name: string;
  total: number;
  kept: number;
}

/** One sentence about rows a row limit leaves out; empty when nothing is cut. */
export function describeRowLimit(counts: SheetCount[], limit: number): string {
  const cut = counts.filter((c) => c.total > c.kept);
  if (cut.length === 0) return '';
  const left = cut.reduce((n, c) => n + (c.total - c.kept), 0);
  const names = cut.map((c) => `${c.name} (${c.total.toLocaleString('en-US')} rows)`).join(', ');
  return `Only the first ${limit.toLocaleString('en-US')} rows of a sheet can be imported, so ${left.toLocaleString('en-US')} row(s) will be left out. Sheets over the limit: ${names}.`;
}
