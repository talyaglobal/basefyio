import { types as pgTypes } from 'pg';

/**
 * Exact result values, asked for by the dashboard's table and SQL editors with the request header
 * `x-basefyio-values: exact`. The driver's defaults lose information on the way to JSON: microseconds
 * are cut, NaN and infinity become null, a bytea turns into an object of numbers, and a large number
 * inside a json value is rounded, which an edit of that cell would then write back.
 *
 * Without the header nothing changes: applications read the long-standing formats.
 */
export const EXACT_VALUES_HEADER = 'x-basefyio-values';

export function wantsExactValues(headers: Record<string, unknown> | undefined): boolean {
  return headers?.[EXACT_VALUES_HEADER] === 'exact';
}

type Parse = (v: string) => unknown;

const defaultParser = (oid: number) => pgTypes.getTypeParser(oid as any, 'text') as Parse;
const asText: Parse = (v) => v;

/** No time zone: the same digits whatever zone this process runs in, marked Z as the API always has on a UTC server. */
const plainTimestamp: Parse = (v) => {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/.exec(v);
  return m ? `${m[1]}T${m[2]}.${(m[3] ?? '').padEnd(3, '0')}Z` : v;
};

/** NaN and the infinities have no JSON number; every other float is one. */
const float: Parse = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
};

/** The usual ISO form, with the digits a Date has no room for; a value a Date cannot hold stays as Postgres wrote it. */
const timestamp = (oid: number): Parse => (v) => {
  const d = defaultParser(oid)(v);
  if (!(d instanceof Date) || Number.isNaN(d.getTime()) || / BC$/.test(v)) return v;
  const iso = d.toISOString();
  const fraction = /:\d{2}\.(\d{4,6})/.exec(v)?.[1];
  return fraction ? iso.replace(/\.\d{3}Z$/, `.${fraction}Z`) : iso;
};

/** Sign, digits without leading and trailing zeros, and the exponent: equal for equal numbers. */
function canonical(n: string): string {
  const [, sign, whole, fraction = '', exponent = '0'] = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(n) ?? [];
  if (whole === undefined) return n;
  const digits = (whole + fraction).replace(/^0+/, '');
  const significant = digits.replace(/0+$/, '');
  if (!significant) return '0';
  return `${sign}${significant}e${Number(exponent) - fraction.length + (digits.length - significant.length)}`;
}

/** Strings are matched first, so digits inside them are not taken for numbers. */
const JSON_TOKENS = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Whether a number written like this is another number once JavaScript has read it. */
export function changedByParsing(source: string): boolean {
  return canonical(source) !== canonical(String(Number(source)));
}

/** Fewer digits than a double keeps, and no exponent: nothing in the text can be lost. */
export const MAY_HOLD_INEXACT_NUMBER = /\d[\d.]{14,}|\d[eE]/;

/** Node 22 and newer; not in the TypeScript library yet. */
export const RawJson = JSON as unknown as {
  rawJSON(source: string): { rawJSON: string };
  isRawJSON(value: unknown): value is { rawJSON: string };
};

/** JSON.parse where a number JavaScript would round becomes a raw JSON value, which JSON.stringify writes with its own digits. */
export function parseJsonExact(text: string): unknown {
  if (!MAY_HOLD_INEXACT_NUMBER.test(text)) return JSON.parse(text);
  const exact = (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source && changedByParsing(context.source)
      ? RawJson.rawJSON(context.source)
      : value;
  return JSON.parse(text, exact as (key: string, value: unknown) => unknown);
}

/** A json value as usual, or its text when parsing it would change a number in it. */
const json: Parse = (v) => {
  if (MAY_HOLD_INEXACT_NUMBER.test(v)) {
    for (const [token] of v.matchAll(JSON_TOKENS)) {
      if (token[0] !== '"' && changedByParsing(token)) return v;
    }
  }
  return JSON.parse(v);
};

const PARSERS: Record<number, Parse> = {
  17: asText, // bytea, as \x…
  114: json,
  3802: json, // jsonb
  600: asText, // point
  718: asText, // circle
  700: float,
  701: float,
  1082: asText, // date
  1114: plainTimestamp,
  1184: timestamp(1184),
  1186: asText, // interval
};
/** Array type -> element type. */
const ARRAYS: Record<number, number> = {
  1001: 17, 199: 114, 3807: 3802, 1017: 600, 719: 718, 1021: 700, 1022: 701, 1182: 1082, 1115: 1114, 1185: 1184, 1187: 1186,
};
const TEXT_ARRAY = 1009;

for (const [array, element] of Object.entries(ARRAYS)) {
  const walk = (x: unknown): unknown => (Array.isArray(x) ? x.map(walk) : x === null ? null : PARSERS[element](String(x)));
  PARSERS[Number(array)] = (v) => walk(defaultParser(TEXT_ARRAY)(v));
}

/** `types` for one query. */
export const exactValueTypes = {
  getTypeParser: (oid: number, format?: any) =>
    format !== 'binary' && PARSERS[oid] ? PARSERS[oid] : pgTypes.getTypeParser(oid, format),
};
