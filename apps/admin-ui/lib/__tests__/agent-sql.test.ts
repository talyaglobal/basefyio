import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import assistant from '../../messages/en/assistant.json';
import { isReadStatement, readThatWritesConfirmation, runPanelSql, sqlRunConfirmation as confirmationOf } from '../agent-sql';

const t = createTranslator({ locale: 'en', messages: { assistant }, namespace: 'assistant.confirmRun' });
const sqlRunConfirmation = (sql: string) => confirmationOf(sql, t);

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

describe('AI panel Run button path (#161 stage 5)', () => {
  function runner(opts: { refuseReadOnly?: boolean; confirm?: boolean } = {}) {
    const calls: Array<{ sql: string; readOnly: boolean }> = [];
    const asked: string[] = [];
    return {
      t,
      calls,
      asked,
      execute: async (sql: string, readOnly: boolean) => {
        calls.push({ sql, readOnly });
        if (readOnly && opts.refuseReadOnly) throw new Error('cannot execute UPDATE in a read-only transaction');
        return { rowCount: 1 };
      },
      confirm: async (c: { title: string }) => {
        asked.push(c.title);
        return opts.confirm ?? true;
      },
    };
  }

  it('runs a plain read at once, over the read-only path', async () => {
    const r = runner();
    expect(await runPanelSql('SELECT * FROM notes', r)).toEqual({ rowCount: 1 });
    expect(r.calls).toEqual([{ sql: 'SELECT * FROM notes', readOnly: true }]);
    expect(r.asked).toEqual([]);
  });

  it('asks before a "read" that changes the database, and runs it only after a yes', async () => {
    const r = runner({ refuseReadOnly: true });
    await runPanelSql('SELECT wipe_orders()', r);
    expect(r.asked).toEqual([readThatWritesConfirmation(t).title]);
    expect(r.calls).toEqual([
      { sql: 'SELECT wipe_orders()', readOnly: true },
      { sql: 'SELECT wipe_orders()', readOnly: false },
    ]);
  });

  it('never runs a refused "read" on the writable path when the person declines', async () => {
    const r = runner({ refuseReadOnly: true, confirm: false });
    expect(await runPanelSql("SELECT setval('orders_id_seq', 1)", r)).toBeNull();
    expect(r.calls.every((c) => c.readOnly)).toBe(true);
  });

  it('confirms a write before anything runs', async () => {
    const declined = runner({ confirm: false });
    expect(await runPanelSql('DELETE FROM notes', declined)).toBeNull();
    expect(declined.calls).toEqual([]);
    const accepted = runner();
    await runPanelSql('DELETE FROM notes', accepted);
    expect(accepted.calls).toEqual([{ sql: 'DELETE FROM notes', readOnly: false }]);
  });

  it('passes other errors through unchanged', async () => {
    const r = {
      t,
      execute: async () => {
        throw new Error('relation "nope" does not exist');
      },
      confirm: async () => true,
    };
    await expect(runPanelSql('SELECT * FROM nope', r)).rejects.toThrow('does not exist');
  });
});
