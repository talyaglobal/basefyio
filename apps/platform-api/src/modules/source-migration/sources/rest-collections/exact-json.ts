/**
 * JSON as a REST source sends it, without losing digits. A number whose text a double cannot hold exactly (an
 * integer beyond 2^53, more than 15 significant digits) comes back as an `ExactNumber` holding the server's own
 * text, so a bigint column or a jsonb value receives every digit. Every other value is plain JSON.
 */

/** A JSON number kept as the text the server sent. */
export class ExactNumber {
  constructor(readonly text: string) {}

  toJSON(): number {
    return Number(this.text);
  }
}

/** Whether JSON.parse hands a reviver the source text of each value (Node 22 and newer do). */
const PARSE_WITH_SOURCE = (() => {
  let ok = false;
  try {
    (JSON.parse as (t: string, r: (this: unknown, k: string, v: unknown, c?: { source?: string }) => unknown) => unknown)('1', (_k, v, c) => {
      ok = typeof c?.source === 'string';
      return v;
    });
  } catch {
    ok = false;
  }
  return ok;
})();

/** A number whose text a double cannot hold exactly. */
export function lossyNumber(value: number, source: string): boolean {
  if (!Number.isFinite(value)) return true;
  if (value === 0) return false;
  if (/^-?\d+$/.test(source)) return !Number.isSafeInteger(value) || String(value) !== source.replace(/^(-?)0+(?=\d)/, '$1');
  const digits = source.replace(/[eE].*$/, '').replace(/[-.+]/g, '').replace(/^0+/, '');
  return digits.length > 15;
}

/** JSON text as values; a number a double cannot hold exactly becomes an ExactNumber. */
export function parseExactJson(text: string): unknown {
  if (!PARSE_WITH_SOURCE) return JSON.parse(text);
  return (JSON.parse as (t: string, r: (this: unknown, k: string, v: unknown, c?: { source?: string }) => unknown) => unknown)(text, (_k, v, c) => {
    if (typeof v === 'number' && typeof c?.source === 'string' && lossyNumber(v, c.source)) return new ExactNumber(c.source);
    return v;
  });
}

/** A value as JSON text, ExactNumbers written with their own digits. */
export function exactJsonText(value: unknown): string {
  if (value instanceof ExactNumber) return value.text;
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : exactJsonText(v))).join(',')}]`;
  if (typeof value === 'object') {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${exactJsonText(v)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value);
}
