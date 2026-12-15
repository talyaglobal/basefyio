import { types as pgTypes } from 'pg';
import { postgrestTypeParsers, postgrestTypesEnabled } from '../../projects/postgrest/value-format';
import type { RelationColumn, TupleValue } from './pgoutput-parser';

/**
 * Column values from the log, converted exactly as the API write path converts them (plan 2.5).
 *
 * pgoutput sends every value in its text output form, the same text a query result carries. Running it
 * through the type parsers the REST data API uses (node-postgres' defaults, bigint as a number while it is
 * safe, and the PostgREST formats when the project switched them on) makes a decoded row JSON-identical
 * to the row an API write returned.
 */
export interface TypeParsers {
  getTypeParser: (oid: number, format?: any) => (value: string) => unknown;
}

/**
 * bigint as a number while it is a safe integer, as the REST data API does (`bigintAsNumber` in
 * projects/public-api.service.ts; repeated here so this file does not import the API service).
 */
const BIGINT_OID = 20;
const bigintAsNumber: TypeParsers = {
  getTypeParser: (oid: number, format?: any) =>
    oid === BIGINT_OID
      ? (v: string) => (Number.isSafeInteger(Number(v)) ? Number(v) : v)
      : (pgTypes.getTypeParser(oid, format) as (v: string) => unknown),
};

/** The parsers a project's REST API uses for its rows. */
export function parsersForProject(modules: unknown): TypeParsers {
  return postgrestTypesEnabled(modules) ? (postgrestTypeParsers as TypeParsers) : bigintAsNumber;
}

export const defaultParsers: TypeParsers = bigintAsNumber;

export interface DecodedRow {
  row: Record<string, unknown>;
  /** Columns whose value the log did not carry (unchanged TOAST values). */
  unchanged: string[];
}

export function decodeTuple(columns: RelationColumn[], values: TupleValue[], parsers: TypeParsers = defaultParsers): DecodedRow {
  const row: Record<string, unknown> = {};
  const unchanged: string[] = [];
  const n = Math.min(columns.length, values.length);
  for (let i = 0; i < n; i++) {
    const col = columns[i];
    const v = values[i];
    switch (v.kind) {
      case 'null':
        row[col.name] = null;
        break;
      case 'unchanged':
        unchanged.push(col.name);
        break;
      case 'text': {
        const parse = parsers.getTypeParser(col.typeOid, 'text') as (s: string) => unknown;
        try {
          row[col.name] = parse(v.value);
        } catch {
          row[col.name] = v.value;
        }
        break;
      }
      case 'binary': {
        // We never ask for binary; keep the bytes readable if a server sends them anyway.
        row[col.name] = (pgTypes.getTypeParser(col.typeOid, 'binary') as (b: Buffer) => unknown)(v.value);
        break;
      }
    }
  }
  return { row, unchanged };
}

/** The replica-identity columns of a decoded row (the key a key-only old tuple carries). */
export function keyOf(columns: RelationColumn[], row: Record<string, unknown>): Record<string, unknown> | null {
  const keys = columns.filter((c) => c.key);
  if (keys.length === 0) return null;
  const out: Record<string, unknown> = {};
  for (const c of keys) {
    if (!(c.name in row)) return null;
    out[c.name] = row[c.name];
  }
  return out;
}
