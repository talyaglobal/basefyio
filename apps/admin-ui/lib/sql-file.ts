/**
 * "Open .sql file" in the SQL editor (#295): a migration script is loaded into a new tab to be
 * read and run by hand. Nothing here runs it.
 */

/** The largest file the editor opens: 2 MB, well past a typical migration and under the tab store. */
export const SQL_FILE_MAX_BYTES = 2 * 1024 * 1024;

export type SqlFileCheck = { ok: true; title: string } | { ok: false; message: string };

/** Whether a picked file can be opened, and the tab title it gets (the name without `.sql`). */
export function checkSqlFile(file: { name: string; size: number; type?: string }): SqlFileCheck {
  const name = file.name || 'script.sql';
  const isSql = /\.(sql|psql|pgsql|txt)$/i.test(name) || /^(text\/|application\/sql)/i.test(file.type ?? '');
  if (!isSql) return { ok: false, message: `${name} is not a .sql file.` };
  if (file.size > SQL_FILE_MAX_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      message: `${name} is ${mb} MB; the editor opens files up to 2 MB. Split it, or apply it over the direct database connection.`,
    };
  }
  const title = name.replace(/\.(sql|psql|pgsql|txt)$/i, '').slice(0, 60) || 'script';
  return { ok: true, title };
}

/** A UTF-8 byte-order mark at the start would reach Postgres as a stray character. */
export function normalizeSqlText(text: string): string {
  return text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
}
