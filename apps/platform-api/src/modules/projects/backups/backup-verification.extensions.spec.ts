import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { extensionsInDump, isExpectedReplayError } from './backup-verification.service';

describe('restore drill: extensions and expected errors', () => {
  it('lists the extensions a dump creates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bfext-'));
    const f = join(dir, 'dump.sql');
    await writeFile(
      f,
      [
        'CREATE EXTENSION IF NOT EXISTS pg_stat_statements WITH SCHEMA public;',
        'COMMENT ON EXTENSION pg_stat_statements IS \'x\';',
        'CREATE EXTENSION IF NOT EXISTS "vector" WITH SCHEMA public;',
        'CREATE EXTENSION pgcrypto;',
        'CREATE TABLE t (id int);',
        '-- CREATE EXTENSION commented;',
      ].join('\n'),
    );
    try {
      expect((await extensionsInDump(f)).sort()).toEqual(['pg_stat_statements', 'pgcrypto', 'vector']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('ignores only the event-trigger permission error', () => {
    expect(isExpectedReplayError('psql:/tmp/x.sql:3432: ERROR:  permission denied to create event trigger "bf_rls_on_new_tables"')).toBe(true);
    expect(isExpectedReplayError('psql:/tmp/x.sql:41: ERROR:  must be owner of extension unaccent')).toBe(true);
    expect(isExpectedReplayError('psql:/tmp/x.sql:9: ERROR:  relation "t" does not exist')).toBe(false);
    expect(isExpectedReplayError('psql:/tmp/x.sql:9: ERROR:  permission denied to create extension "vector"')).toBe(false);
  });
});
