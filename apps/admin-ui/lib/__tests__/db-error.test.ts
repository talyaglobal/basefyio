import { describe, expect, it } from 'vitest';
import { friendlyDbError } from '@/lib/db-error';

describe('friendlyDbError', () => {
  it('translates a bad timestamp', () => {
    expect(
      friendlyDbError('Update failed: invalid input syntax for type timestamp with time zone: "tomorrow-ish"', 'due_at'),
    ).toBe('"tomorrow-ish" is not valid for "due_at". Enter a date and time, for example 2026-12-31 14:30.');
  });

  it('translates enum, length and range errors', () => {
    expect(friendlyDbError('Update failed: invalid input value for enum mood: "meh"', 'mood')).toContain('not one of the allowed values');
    expect(friendlyDbError('Insert failed: value too long for type character varying(10)')).toBe('The text is too long: at most 10 characters.');
    expect(friendlyDbError('Update failed: value "99999999999" is out of range for type integer', 'n')).toContain('too large or too small for "n"');
    expect(friendlyDbError('Update failed: date/time field value out of range: "2026-13-40"')).toContain('not a real date');
  });

  it('translates constraint violations', () => {
    expect(friendlyDbError('Update failed: duplicate key value violates unique constraint "users_email_key"')).toContain('must be unique');
    expect(friendlyDbError('Insert failed: null value in column "title" of relation "t" violates not-null constraint')).toBe('Column "title" cannot be empty.');
    expect(friendlyDbError('Update failed: insert or update on table "a" violates foreign key constraint "a_b_fkey"')).toContain('does not exist');
    expect(friendlyDbError('update or delete on table "a" violates foreign key constraint "b_a_fkey" on table "b"')).toContain('Rows in "b"');
    expect(friendlyDbError('Update failed: new row for relation "a" violates check constraint "positive"')).toContain('"positive"');
  });

  it('keeps a message it does not know', () => {
    expect(friendlyDbError('Row not found')).toBe('Row not found');
    expect(friendlyDbError('Update failed: something unusual')).toBe('Update failed: something unusual');
  });
});
