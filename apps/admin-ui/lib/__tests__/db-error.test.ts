import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import { dbErrorText } from '@/lib/db-error';
import tableEditor from '../../messages/en/tableEditor.json';

const t = createTranslator({ locale: 'en', messages: { tableEditor }, namespace: 'tableEditor' });
const say = (message: string, column?: string) => dbErrorText(message, t, column);

describe('dbErrorText', () => {
  it('translates a bad timestamp', () => {
    expect(
      say('Update failed: invalid input syntax for type timestamp with time zone: "tomorrow-ish"', 'due_at'),
    ).toBe('"tomorrow-ish" is not valid for "due_at". Enter a date and time, for example 2026-12-31 14:30.');
  });

  it('translates enum, length and range errors', () => {
    expect(say('Update failed: invalid input value for enum mood: "meh"', 'mood')).toContain('not one of the allowed values');
    expect(say('Insert failed: value too long for type character varying(10)')).toBe('The text is too long: at most 10 characters.');
    expect(say('Update failed: value "99999999999" is out of range for type integer', 'n')).toContain('too large or too small for "n"');
    expect(say('Update failed: date/time field value out of range: "2026-13-40"')).toContain('not a real date');
  });

  it('translates constraint violations', () => {
    expect(say('Update failed: duplicate key value violates unique constraint "users_email_key"')).toContain('must be unique');
    expect(say('Insert failed: null value in column "title" of relation "t" violates not-null constraint')).toBe('Column "title" cannot be empty.');
    expect(say('Update failed: insert or update on table "a" violates foreign key constraint "a_b_fkey"')).toContain('does not exist');
    expect(say('update or delete on table "a" violates foreign key constraint "b_a_fkey" on table "b"')).toContain('Rows in "b"');
    expect(say('Update failed: new row for relation "a" violates check constraint "positive"')).toContain('"positive"');
  });

  it('writes the examples, with and without the value and the column', () => {
    expect(say('Update failed: invalid input syntax for type json', 'meta')).toBe(
      'That value is not valid for "meta". Enter valid JSON, for example {"key": "value"}.',
    );
    expect(say('Update failed: invalid input syntax for type inet: "x"')).toBe('"x" is not valid. Enter a valid inet.');
    expect(say('Update failed: invalid input syntax for type integer: "a{b}\'c"', "it's")).toBe('"a{b}\'c" is not valid for "it\'s". Enter a whole number.');
  });

  it('leaves a message it does not know to the caller', () => {
    expect(say('Row not found')).toBeNull();
    expect(say('Update failed: something unusual')).toBeNull();
  });
});
