import type { Translator } from '@/lib/i18n/translator';

type Texts = Translator<'tableEditor'>;

/**
 * The table editor gets Postgres's own words back ("Update failed: invalid input
 * syntax for type timestamp with time zone: ..."). Say what to change instead.
 */
const PREFIX = /^(?:(?:update|insert|delete) failed|invalid input value):\s*/i;

/** What to enter for a type: a branch of `dbError.syntax`; `other` names the type itself. */
const EXPECTED: [RegExp, string][] = [
  [/^timestamp/, 'timestamp'],
  [/^date$/, 'date'],
  [/^time/, 'time'],
  [/^(smallint|integer|bigint)$/, 'wholeNumber'],
  [/^(numeric|real|double precision)$/, 'number'],
  [/^boolean$/, 'boolean'],
  [/^uuid$/, 'uuid'],
  [/^jsonb?$/, 'json'],
];

/** The arguments that say which kind of value a type wants. */
const wanted = (type: string) => ({
  type,
  expected: EXPECTED.find(([re]) => re.test(type.toLowerCase()))?.[1] ?? 'other',
  json: '{"key": "value"}',
});

/** Long input is cut so the message stays readable. */
const shown = (v: string) => (v.length > 60 ? `${v.slice(0, 60)}…` : v);

/** `place` chooses the sentence that names the column. */
interface Place {
  place: 'column' | 'none';
  column: string;
}

const RULES: [RegExp, (m: RegExpMatchArray, t: Texts, at: Place) => string][] = [
  [/^invalid input syntax for type ([\w ]+?): "([\s\S]*)"/i, (m, t, at) => t('dbError.syntax', { ...at, ...wanted(m[1]), value: shown(m[2]) })],
  [/^invalid input syntax for type (\w+)/i, (m, t, at) => t('dbError.syntaxNoValue', { ...at, ...wanted(m[1]) })],
  [/^invalid input value for enum (\S+): "([\s\S]*)"/i, (m, t, at) => t('dbError.enum', { ...at, value: shown(m[2]), type: m[1] })],
  [/^date\/time field value out of range: "([\s\S]*)"/i, (m, t, at) => t('dbError.notADate', { ...at, value: shown(m[1]) })],
  [/^value "([\s\S]*)" is out of range for type ([\w ]+)/i, (m, t, at) => t('dbError.outOfRange', { ...at, value: shown(m[1]), type: m[2] })],
  [/^numeric field overflow/i, (_m, t, at) => t('dbError.tooManyDigits', { ...at })],
  [/^value too long for type character(?: varying)?\((\d+)\)/i, (m, t, at) => t('dbError.tooLong', { ...at, max: m[1] })],
  [/^duplicate key value violates unique constraint "([^"]+)"/i, (m, t) => t('dbError.duplicate', { constraint: m[1] })],
  [/^null value in column "([^"]+)"/i, (m, t) => t('dbError.empty', { name: m[1] })],
  [/^insert or update on table "[^"]+" violates foreign key constraint "([^"]+)"/i, (m, t) => t('dbError.noReferencedRow', { constraint: m[1] })],
  [/^update or delete on table "[^"]+" violates foreign key constraint "[^"]+" on table "([^"]+)"/i, (m, t) => t('dbError.stillReferenced', { table: m[1] })],
  [/^new row for relation "[^"]+" violates check constraint "([^"]+)"/i, (m, t) => t('dbError.check', { constraint: m[1] })],
];

/** The sentence for a message Postgres wrote, or null for one this does not recognise: show that as it came. */
export function dbErrorText(message: string, t: Texts, column?: string): string | null {
  const raw = message.replace(PREFIX, '').replace(PREFIX, '').trim();
  for (const [re, say] of RULES) {
    const m = raw.match(re);
    if (m) return say(m, t, { place: column ? 'column' : 'none', column: column ?? '' });
  }
  return null;
}
