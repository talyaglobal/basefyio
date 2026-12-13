import { types as pgTypes } from 'pg';

/**
 * Value formats of the REST data API when a project turns on "PostgREST value formats" (#442).
 * PostgREST answers with Postgres's own JSON rendering (`to_json`), so:
 *
 *   numeric      12.50                  -> 12.5 (a JSON number; NaN / Infinity stay strings,
 *                                          and a value a double cannot hold exactly stays a string)
 *   date         2026-12-13             -> "2026-12-13"            (was "2026-12-13T00:00:00.000Z")
 *   timestamp    2026-12-13 10:00:00    -> "2026-12-13T10:00:00"   (was an ISO string in UTC)
 *   timestamptz  2026-12-13 10:00:00+00 -> "2026-12-13T10:00:00+00:00"
 *
 * Arrays of these follow the same rules. bigint stays as it is today (a number while it is a
 * safe integer). Everything else keeps the driver's default. Off by default: existing apps read
 * the long-standing formats.
 */

const OID = {
  int8: 20,
  numeric: 1700,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  numericArray: 1231,
  dateArray: 1182,
  timestampArray: 1115,
  timestamptzArray: 1185,
  textArray: 1009,
} as const;

/** Digits a double keeps exactly. */
const MAX_EXACT_DIGITS = 15;

export function formatNumeric(v: string): number | string {
  if (!/^-?\d+(\.\d+)?$/.test(v)) return v; // NaN, Infinity, -Infinity
  const significant = v.replace(/^-/, '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '');
  if (significant.length > MAX_EXACT_DIGITS) return v;
  return Number(v);
}

export function formatDate(v: string): string {
  return v;
}

export function formatTimestamp(v: string): string {
  return v.replace(/^(\d{4,}-\d{2}-\d{2}) (\d)/, '$1T$2');
}

export function formatTimestamptz(v: string): string {
  // The server writes "+00", "+05:30" or "-03:00:00"; to_json writes hours and minutes.
  return formatTimestamp(v).replace(/([+-]\d{2})$/, '$1:00');
}

const parseInt8 = (v: string) => (Number.isSafeInteger(Number(v)) ? Number(v) : v);

function arrayOf(fn: (v: string) => unknown) {
  const walk = (x: unknown): unknown => (Array.isArray(x) ? x.map(walk) : x === null ? null : fn(String(x)));
  // Looked up on use, not at import: the driver's text[] parser splits the array literal.
  return (v: string) => walk((pgTypes.getTypeParser(OID.textArray as any, 'text') as (s: string) => unknown)(v));
}

const PARSERS: Record<number, (v: string) => unknown> = {
  [OID.int8]: parseInt8,
  [OID.numeric]: formatNumeric,
  [OID.date]: formatDate,
  [OID.timestamp]: formatTimestamp,
  [OID.timestamptz]: formatTimestamptz,
  [OID.numericArray]: arrayOf(formatNumeric),
  [OID.dateArray]: arrayOf(formatDate),
  [OID.timestampArray]: arrayOf(formatTimestamp),
  [OID.timestamptzArray]: arrayOf(formatTimestamptz),
};

/** `types` for a pg Pool: the formats above, the driver's defaults for everything else. */
export const postgrestTypeParsers = {
  getTypeParser: (oid: number, format?: any) =>
    format !== 'binary' && PARSERS[oid] ? PARSERS[oid] : pgTypes.getTypeParser(oid, format),
};

/** The key in `Project.modules` that holds the switch; anything but `true` is off. */
export const REST_POSTGREST_TYPES_KEY = 'restPostgrestTypes';

export function postgrestTypesEnabled(modules: unknown): boolean {
  return !!modules && typeof modules === 'object' && (modules as Record<string, unknown>)[REST_POSTGREST_TYPES_KEY] === true;
}
