/**
 * #586: CSV formula injection. A spreadsheet that opens a CSV runs a cell starting with `=`, `+`,
 * `-` or `@` (and one starting with a tab or a carriage return) as a formula, so a stored value
 * like `=HYPERLINK("http://evil","Click")` becomes a live link. Such a cell gets a leading
 * apostrophe, the usual neutraliser: spreadsheets show the text instead of evaluating it.
 *
 * A plain number (`-5`, `+3.2`, `-1e5`) is left alone: it starts with a sign but is no formula,
 * and prefixing it would turn numbers into text. `-1+1` is not a plain number and is prefixed.
 */

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function neutraliseCsvFormula(text: string): string {
  return FORMULA_START.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;
}

/**
 * Whether the REST API's `Accept: text/csv` answers neutralise formula cells. That output is data
 * for programs as much as for spreadsheets, and the guard changes the bytes a program reads back
 * (`=x` becomes `'=x`), so it is opt-in: per project (Settings -> CSV formula protection, #622), or
 * for the whole installation with `REST_CSV_FORMULA_GUARD=on`. Dashboard exports always neutralise.
 */
export const REST_CSV_FORMULA_GUARD_ENV = 'REST_CSV_FORMULA_GUARD';

export function restCsvFormulaGuardOn(value: unknown = process.env[REST_CSV_FORMULA_GUARD_ENV]): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'on';
}

/** The key in `Project.modules` that holds the project's switch (#622); anything but `true` is off. */
export const REST_CSV_FORMULA_GUARD_KEY = 'restCsvFormulaGuard';

export function csvFormulaGuardEnabled(modules: unknown): boolean {
  return !!modules && typeof modules === 'object' && (modules as Record<string, unknown>)[REST_CSV_FORMULA_GUARD_KEY] === true;
}
