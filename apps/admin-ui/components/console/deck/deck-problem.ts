// What is wrong with a deck's JSON, in the interface language. The English output is the same as
// `errors` of parseDeck (lib/decks/schema): the rules' own sentences and zod's.
import type { DeckIssue } from '@/lib/decks/schema';
import type { Translator } from '@/lib/i18n/translator';

type T = Translator<'consoleDecks.invalid'>;

const typeName = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** The sizes zod counts in: characters for a text, items for a list. */
const sized = (origin: unknown) => (origin === 'string' || origin === 'array' ? origin : 'other');

function sentence(t: T, { code, message, detail }: DeckIssue): string {
  const d = detail as Record<string, any>;
  if (code === 'not_json') return t('notJson', { message });
  if (d.params?.rule === 'needs') return t('needs', { kind: String(d.params.kind), field: String(d.params.field) });
  if (d.params?.rule === 'cells') return t('cells', { cells: String(d.params.cells), columns: String(d.params.columns) });
  if (d.params?.rule === 'duplicateId') return t('duplicateId', { id: String(d.params.id) });
  // The three rules of the schema that word themselves.
  if (message === 'Use lowercase letters, digits and dashes') return t('idFormat');
  if (message === 'Every slide needs a title') return t('titleMissing');
  if (message === 'Use yyyy-mm-dd') return t('dateFormat');
  switch (code) {
    case 'invalid_type':
      return t('type', { expected: String(d.expected), received: typeName(d.input) });
    case 'invalid_value': {
      const values = (d.values as unknown[]).map((v) => JSON.stringify(v));
      return values.length === 1 ? t('value', { value: values[0] }) : t('option', { values: values.join('|') });
    }
    case 'too_small':
      return t('tooSmall', { exact: d.exact ? 'yes' : 'no', origin: sized(d.origin), kind: String(d.origin), limit: String(d.minimum) });
    case 'too_big':
      return t('tooBig', { exact: d.exact ? 'yes' : 'no', origin: sized(d.origin), kind: String(d.origin), limit: String(d.maximum) });
    case 'invalid_format':
      return t('pattern', { pattern: String(d.pattern) });
    case 'unrecognized_keys':
      return t('unknownKeys', { count: d.keys.length, keys: (d.keys as string[]).map((k) => JSON.stringify(k)).join(', ') });
    default:
      return t('other');
  }
}

/** "slide 2 (ask) > title: Every slide needs a title". */
export function describeDeckIssue(t: T, issue: DeckIssue): string {
  const parts = issue.where.map((w) =>
    typeof w === 'string' ? w : t('slide', { number: String(w.slide), hasId: w.id === undefined ? 'no' : 'yes', id: w.id ?? '' }),
  );
  const text = sentence(t, issue);
  return parts.length ? `${parts.join(' > ')}: ${text}` : text;
}
