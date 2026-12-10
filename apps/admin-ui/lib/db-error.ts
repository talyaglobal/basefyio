/**
 * The table editor gets Postgres's own words back ("Update failed: invalid input
 * syntax for type timestamp with time zone: ..."). Say what to change instead.
 * A message this does not recognise is returned as it came, so nothing is lost.
 */
const PREFIX = /^(?:(?:update|insert|delete) failed|invalid input value):\s*/i;

const TYPE_HINTS: [RegExp, string][] = [
  [/^timestamp/, 'a date and time, for example 2026-12-31 14:30'],
  [/^date$/, 'a date, for example 2026-12-31'],
  [/^time/, 'a time, for example 14:30'],
  [/^(smallint|integer|bigint)$/, 'a whole number'],
  [/^(numeric|real|double precision)$/, 'a number'],
  [/^boolean$/, 'true or false'],
  [/^uuid$/, 'a UUID, for example 123e4567-e89b-12d3-a456-426614174000'],
  [/^jsonb?$/, 'valid JSON, for example {"key": "value"}'],
];

function expected(type: string): string {
  const t = type.toLowerCase();
  return TYPE_HINTS.find(([re]) => re.test(t))?.[1] ?? `a valid ${type}`;
}

/** Long input is cut so the message stays readable. */
const shown = (v: string) => `"${v.length > 60 ? `${v.slice(0, 60)}…` : v}"`;

const RULES: [RegExp, (m: RegExpMatchArray, column?: string) => string][] = [
  [/^invalid input syntax for type ([\w ]+?): "([\s\S]*)"/i, (m, c) => `${shown(m[2])} is not valid${c ? ` for ${c}` : ''}. Enter ${expected(m[1])}.`],
  [/^invalid input syntax for type (\w+)/i, (m, c) => `That value is not valid${c ? ` for ${c}` : ''}. Enter ${expected(m[1])}.`],
  [/^invalid input value for enum (\S+): "([\s\S]*)"/i, (m, c) => `${shown(m[2])} is not one of the allowed values${c ? ` for ${c}` : ''} (type ${m[1]}).`],
  [/^date\/time field value out of range: "([\s\S]*)"/i, (m, c) => `${shown(m[1])} is not a real date or time${c ? ` for ${c}` : ''}. Use year-month-day, for example 2026-12-31.`],
  [/^value "([\s\S]*)" is out of range for type ([\w ]+)/i, (m, c) => `${shown(m[1])} is too large or too small${c ? ` for ${c}` : ''} (${m[2]}).`],
  [/^numeric field overflow/i, (_m, c) => `That number has too many digits${c ? ` for ${c}` : ''}.`],
  [/^value too long for type character(?: varying)?\((\d+)\)/i, (m, c) => `The text is too long${c ? ` for ${c}` : ''}: at most ${m[1]} characters.`],
  [/^duplicate key value violates unique constraint "([^"]+)"/i, (m) => `Another row already has this value, and it must be unique (constraint ${m[1]}).`],
  [/^null value in column "([^"]+)"/i, (m) => `Column "${m[1]}" cannot be empty.`],
  [/^insert or update on table "[^"]+" violates foreign key constraint "([^"]+)"/i, (m) => `The referenced row does not exist. Enter a value that is in the linked table (constraint ${m[1]}).`],
  [/^update or delete on table "[^"]+" violates foreign key constraint "[^"]+" on table "([^"]+)"/i, (m) => `Rows in "${m[1]}" still point to this row. Change or delete those first.`],
  [/^new row for relation "[^"]+" violates check constraint "([^"]+)"/i, (m) => `This value breaks the table rule "${m[1]}".`],
];

export function friendlyDbError(message: string, column?: string): string {
  const raw = message.replace(PREFIX, '').replace(PREFIX, '').trim();
  const name = column ? `"${column}"` : undefined;
  for (const [re, say] of RULES) {
    const m = raw.match(re);
    if (m) return say(m, name);
  }
  return message;
}
