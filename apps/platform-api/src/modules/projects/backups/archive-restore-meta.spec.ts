import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { writeRestoreScript } from './archive-restore-sql';

/**
 * Security: an uploaded archive's dump.sql is untrusted. Nothing in it may reach
 * psql's meta-command parser (`\!` runs a shell, `\i` reads files, `\c` reconnects,
 * backticks in `\set` run a shell).
 */
const MALICIOUS = [
  'CREATE TABLE public.t (id int, v text);',
  '\\! id > /tmp/pwned',
  "\\set leak `env`",
  '\\connect other_db',
  '\\i /etc/hosts',
  '\\o |cat',
  'COPY public.t (id, v) FROM stdin;',
  '1\t\\N',
  '\\.',
  'SELECT 1;',
].join('\n');

describe('restore script never carries psql meta-commands', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bf-restore-meta-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('drops every backslash command outside COPY data', async () => {
    const p = join(dir, 'dump.sql');
    const out = join(dir, 'restore.sql');
    await writeFile(p, MALICIOUS);
    await writeRestoreScript(p, out, { targetOwner: '', stripAll: true });
    const lines = (await readFile(out, 'utf8')).split('\n');
    const meta = lines.filter((l) => /^\s*\\/.test(l) && l !== '\\.' && l !== '1\t\\N');
    expect(meta).toEqual([]);
    // The COPY block is data and stays whole.
    expect(lines).toContain('1\t\\N');
    expect(lines).toContain('\\.');
  });
});
