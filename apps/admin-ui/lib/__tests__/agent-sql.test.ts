import { describe, expect, it } from 'vitest';
import { isReadStatement, sqlRunConfirmation } from '../agent-sql';

describe('AI panel Run confirmation (#161 stage 5)', () => {
  it('runs one read at once', () => {
    expect(sqlRunConfirmation('SELECT * FROM notes;')).toBeNull();
    expect(sqlRunConfirmation('WITH x AS (SELECT 1) SELECT * FROM x')).toBeNull();
    expect(sqlRunConfirmation("-- drop it later\nSELECT 'DROP TABLE x'")).toBeNull();
  });

  it('asks before a write or a schema change', () => {
    for (const sql of ['INSERT INTO notes (t) VALUES (1);', 'CREATE TABLE t (id int);', 'ALTER TABLE t ADD c int;', 'UPDATE t SET a = 1;']) {
      const c = sqlRunConfirmation(sql);
      expect(c, sql).not.toBeNull();
      expect(c!.confirmText).toBe('Run');
    }
    expect(sqlRunConfirmation('CREATE TABLE t (id int);')!.destructive).toBe(false);
  });

  it('marks deletes and drops as destructive (confirm-to-proceed, not a refusal)', () => {
    for (const sql of ['DROP TABLE notes;', 'TRUNCATE notes;', 'DELETE FROM notes WHERE id = 1;']) {
      const c = sqlRunConfirmation(sql)!;
      expect(c.destructive, sql).toBe(true);
      expect(c.title).toBe('Run destructive SQL?');
    }
  });

  it('asks before several statements, even when each is a read', () => {
    expect(isReadStatement('SELECT 1; SELECT 2;')).toBe(false);
    expect(sqlRunConfirmation('SELECT 1; SELECT 2;')).not.toBeNull();
  });

  it('warns about a policy that lets anyone write', () => {
    const c = sqlRunConfirmation('CREATE POLICY p ON t FOR INSERT WITH CHECK (true);')!;
    expect(c.destructive).toBe(true);
    expect(c.description).toMatch(/anyone with your public key/);
  });
});
