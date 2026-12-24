import { describe, expect, it } from 'vitest';
import { checkSqlFile, normalizeSqlText, SQL_FILE_MAX_BYTES } from '../sql-file';

describe('checkSqlFile (#295)', () => {
  it('opens a .sql file and names the tab after it', () => {
    expect(checkSqlFile({ name: '20240101_init.sql', size: 1200 })).toEqual({ ok: true, title: '20240101_init' });
  });

  it('accepts exactly 2 MB and refuses anything larger, saying what to do', () => {
    expect(checkSqlFile({ name: 'a.sql', size: SQL_FILE_MAX_BYTES }).ok).toBe(true);
    const big = checkSqlFile({ name: 'dump.sql', size: SQL_FILE_MAX_BYTES + 1 });
    expect(big.ok).toBe(false);
    expect(big).toEqual({ ok: false, problem: 'tooBig', name: 'dump.sql', size: '2.0' });
  });

  it('refuses a file that is not SQL text', () => {
    expect(checkSqlFile({ name: 'photo.png', size: 10, type: 'image/png' }).ok).toBe(false);
    expect(checkSqlFile({ name: 'schema', size: 10, type: 'application/sql' }).ok).toBe(true);
  });

  it('drops a byte-order mark and Windows line endings', () => {
    expect(normalizeSqlText('﻿select 1;\r\nselect 2;')).toBe('select 1;\nselect 2;');
  });
});
