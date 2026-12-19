import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { DumpEvent, DumpStatementSplitter, isPgDumpMetaCommand, readDumpLines, replayDump } from './dump-replay';
import { writeRestoreScript } from './archive-restore-sql';

function split(text: string): DumpEvent[] {
  const s = new DumpStatementSplitter();
  const out: DumpEvent[] = [];
  for (const line of text.split('\n')) out.push(...s.push(line));
  out.push(...s.end());
  return out;
}

const kinds = (evs: DumpEvent[]) => evs.map((e) => e.kind);
const sqlTexts = (evs: DumpEvent[]) => evs.filter((e) => e.kind === 'sql').map((e) => (e as { text: string }).text);
const metaLines = (evs: DumpEvent[]) => evs.filter((e) => e.kind === 'meta').map((e) => (e as { line: string }).line);

/** A pg Client stand-in: records statements and COPY data. */
function fakeClient(opts: { failCopy?: 'before' | 'during'; failSql?: RegExp } = {}) {
  const sent: string[] = [];
  const copied: string[] = [];
  return {
    sent,
    copied,
    query(q: any): any {
      if (typeof q === 'string') {
        sent.push(q);
        return opts.failSql?.test(q) ? Promise.reject(new Error('permission denied')) : Promise.resolve({});
      }
      const conn = {
        query: (t: string) => sent.push(t),
        sendCopyFromChunk: (b: Buffer) => {
          copied.push(b.toString('utf8'));
          if (opts.failCopy === 'during') q.handleError(new Error('invalid input syntax'));
        },
        endCopyFrom: () => {
          q.handleCommandComplete();
          q.handleReadyForQuery();
        },
        stream: { writable: true },
      };
      q.submit(conn);
      if (opts.failCopy === 'before') {
        setImmediate(() => q.handleError(new Error('relation "public.missing" does not exist')));
      } else {
        q.handleCopyInResponse(conn);
      }
      return q;
    },
  };
}

describe('dump replay: psql meta-commands never run', () => {
  it.each([
    ['\\! id > /tmp/pwned'],
    ['\\set leak `env`'],
    ['\\connect other_db'],
    ['\\c other_db'],
    ['\\i /etc/hosts'],
    ['\\ir ../../etc/passwd'],
    ['\\o |sh'],
    ['\\gexec'],
    ["\\copy public.t from program 'id'"],
    ['\\setenv PGPASSWORD x'],
    ['\\.'],
    ['   \\! id'],
    ['\t\\! id'],
    ['\\! id\r'],
  ])('a line %j between statements is a meta event, not SQL', (line) => {
    const evs = split(['SELECT 1;', line, 'SELECT 2;'].join('\n'));
    expect(kinds(evs)).toEqual(['sql', 'meta', 'sql']);
    expect(sqlTexts(evs).join('\n')).not.toContain('\\');
  });

  it('a meta line after the leading comments of a statement is still caught', () => {
    const evs = split(['--', '-- Name: t; Type: TABLE', '--', '\\! id', 'CREATE TABLE t (x int);'].join('\n'));
    expect(metaLines(evs)).toEqual(['\\! id']);
    expect(sqlTexts(evs)).toEqual(['--\n-- Name: t; Type: TABLE\n--\nCREATE TABLE t (x int);']);
  });

  it("pg_dump's own \\restrict / \\unrestrict are recognised", () => {
    expect(isPgDumpMetaCommand('\\restrict AbC123')).toBe(true);
    expect(isPgDumpMetaCommand('\\unrestrict AbC123')).toBe(true);
    expect(isPgDumpMetaCommand('\\! id')).toBe(false);
    expect(isPgDumpMetaCommand('\\restrictx')).toBe(false);
  });

  it('a backslash inside a statement is sent to the server as SQL text (a syntax error there), and counted', () => {
    const s = new DumpStatementSplitter();
    const evs = [...s.push('SELECT 1 \\! id'), ...s.push(';')];
    expect(kinds(evs)).toEqual(['sql']);
    expect(s.strayBackslashes).toBe(1);
    const s2 = new DumpStatementSplitter();
    s2.push('SELECT 1; \\! id');
    expect(s2.strayBackslashes).toBe(1);
  });

  it('a line continuation trick stays inside the statement', () => {
    const evs = split(['SELECT 1 \\', '! id;'].join('\n'));
    expect(kinds(evs)).toEqual(['sql']);
  });

  it('dollar-quoted bodies may hold backslash lines; they are part of the statement', () => {
    const body = ['CREATE FUNCTION f() RETURNS text LANGUAGE sql AS $fn$', "\\! not a command", "SELECT 'x';", '$fn$;'];
    const evs = split([...body, '\\! id', 'SELECT 2;'].join('\n'));
    expect(kinds(evs)).toEqual(['sql', 'meta', 'sql']);
    expect(sqlTexts(evs)[0]).toBe(body.join('\n'));
  });

  it('quotes: E-string escapes, standard strings, quoted identifiers, nested comments', () => {
    const evs = split(
      [
        "SELECT E'it\\'s ; still';",
        '\\! a',
        "SELECT 'C:\\';",
        '\\! b',
        'SELECT 1 AS "we;ird""";',
        '\\! c',
        'SELECT /* outer /* inner ; */ still ; */ 1;',
        '\\! d',
      ].join('\n'),
    );
    expect(kinds(evs)).toEqual(['sql', 'meta', 'sql', 'meta', 'sql', 'meta', 'sql', 'meta']);
  });

  it('an unterminated quote swallows the rest: nothing after it is treated as a command', () => {
    const evs = split(["SELECT 'open", '\\! id', "close';"].join('\n'));
    expect(kinds(evs)).toEqual(['sql']);
  });

  it('CRLF dumps split the same way', () => {
    const evs = split(['SELECT 1;\r', '\\! id\r', 'COPY public.t (a) FROM stdin;\r', 'x\r', '\\.\r', 'SELECT 2;\r'].join('\n'));
    expect(kinds(evs)).toEqual(['sql', 'meta', 'copy', 'data', 'copyEnd', 'sql']);
  });

  it('psql variables are not interpolated: the text goes to the server as written', () => {
    const evs = split("SELECT :LAST_ERROR_MESSAGE, :'DBNAME';");
    expect(sqlTexts(evs)).toEqual(["SELECT :LAST_ERROR_MESSAGE, :'DBNAME';"]);
  });

  it('SET client_encoding is skipped: the driver always talks UTF-8', () => {
    const evs = split("SET client_encoding = 'SJIS';\nSET NAMES 'BIG5';\nSET client_min_messages = warning;");
    expect(kinds(evs)).toEqual(['skipped', 'skipped', 'sql']);
  });
});

describe('dump replay: COPY data', () => {
  it('data lines starting with a backslash are data; the terminator ends the block', () => {
    const evs = split(
      ['COPY public.t (id, v) FROM stdin;', '1\t\\N', '\\\\x41\tb', '\\! id', '\\.', '\\! after'].join('\n'),
    );
    expect(evs).toEqual([
      { kind: 'copy', text: 'COPY public.t (id, v) FROM stdin;' },
      { kind: 'data', line: '1\t\\N' },
      { kind: 'data', line: '\\\\x41\tb' },
      { kind: 'data', line: '\\! id' },
      { kind: 'copyEnd' },
      { kind: 'meta', line: '\\! after' },
    ]);
  });

  it('a COPY written with comments or over two lines is still a COPY', () => {
    expect(kinds(split('COPY public.t (a) FROM /* c */ STDIN;\nx\n\\.'))).toEqual(['copy', 'data', 'copyEnd']);
    expect(kinds(split('copy public.t (a)\n  from stdin with (format csv);\nx\n\\.'))).toEqual(['copy', 'data', 'copyEnd']);
  });

  it('COPY ... TO stdout and a COPY hidden in a comment or string are not copy-in', () => {
    expect(kinds(split('COPY public.t TO stdout;'))).toEqual(['sql']);
    expect(kinds(split("SELECT 'COPY t FROM stdin';"))).toEqual(['sql']);
    expect(kinds(split('-- COPY t FROM stdin;\nSELECT 1;'))).toEqual(['sql']);
  });

  it('text after the COPY statement on its line runs after the data', () => {
    expect(kinds(split('COPY public.t FROM stdin; SELECT 9;\nx\n\\.'))).toEqual(['copy', 'data', 'copyEnd', 'sql']);
  });
});

describe('dump replay: statement splitting', () => {
  it('rules with parenthesised actions and BEGIN ATOMIC bodies are one statement each', () => {
    const rule = 'CREATE RULE r AS ON INSERT TO public.t DO INSTEAD (INSERT INTO public.a VALUES (1); INSERT INTO public.b VALUES (2));';
    const fn = [
      'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql',
      'BEGIN ATOMIC',
      ' SELECT CASE WHEN true THEN 1 ELSE 2 END;',
      ' SELECT 2;',
      'END;',
    ].join('\n');
    expect(sqlTexts(split(`${rule}\n${fn}\nBEGIN;\nCOMMIT;`))).toEqual([rule, fn, 'BEGIN;', 'COMMIT;']);
  });

  it('several statements on one line are split; a last statement without ; is kept', () => {
    expect(sqlTexts(split('SELECT 1; SELECT 2;\nSELECT 3'))).toEqual(['SELECT 1;', ' SELECT 2;', 'SELECT 3']);
  });
});

describe('replayDump', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bf-replay-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const MALICIOUS = [
    '\\restrict k3y',
    'SET client_encoding = \'UTF8\';',
    'CREATE TABLE public.t (id int, v text);',
    '\\! id > /tmp/pwned',
    '\\set leak `env`',
    'COPY public.t (id, v) FROM stdin;',
    '1\t\\N',
    '2\t\\! data, not a command',
    '\\.',
    'SELECT 1;',
    '\\unrestrict k3y',
  ].join('\n');

  it('runs SQL and streams COPY data; meta-commands never reach the server', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(p, MALICIOUS);
    const c = fakeClient();
    const res = await replayDump(c, p, { before: ['-- before'], after: ['-- after'] });
    expect(c.sent).toEqual([
      '-- before',
      'CREATE TABLE public.t (id int, v text);',
      'COPY public.t (id, v) FROM stdin;',
      'SELECT 1;',
      '-- after',
    ]);
    expect(c.copied.join('')).toBe('1\t\\N\n2\t\\! data, not a command\n');
    expect(res).toEqual(expect.objectContaining({ copies: 1, errorCount: 0, metaCommandsSkipped: 2 }));
  });

  it('a COPY the server refuses skips its data: no data line is run as SQL', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(p, ['COPY public.missing (a) FROM stdin;', 'DROP TABLE x;', '\\! id', '\\.', 'SELECT 1;'].join('\n'));
    const c = fakeClient({ failCopy: 'before' });
    const res = await replayDump(c, p);
    expect(c.sent).toEqual(['COPY public.missing (a) FROM stdin;', 'SELECT 1;']);
    expect(c.copied).toEqual([]);
    expect(res.errorCount).toBe(1);
    expect(res.errors[0]).toMatch(/does not exist/);
  });

  it('a COPY that fails midway drops the rest of its data and goes on', async () => {
    const p = join(dir, 'dump.sql');
    const rows = Array.from({ length: 30000 }, (_, i) => `${i}\tvalue-${i}`);
    await writeFile(p, ['COPY public.t (a, b) FROM stdin;', ...rows, '\\.', 'SELECT 1;'].join('\n'));
    const c = fakeClient({ failCopy: 'during' });
    const res = await replayDump(c, p);
    expect(c.copied.length).toBe(1);
    expect(c.sent).toEqual(['COPY public.t (a, b) FROM stdin;', 'SELECT 1;']);
    expect(res.errorCount).toBe(1);
  });

  it('statement errors are counted and the replay goes on, as psql did with ON_ERROR_STOP=0', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(p, 'CREATE EXTENSION pg_cron;\nCREATE TABLE public.a (x int);\n');
    const c = fakeClient({ failSql: /EXTENSION/ });
    const res = await replayDump(c, p);
    expect(c.sent).toHaveLength(2);
    expect(res.errorCount).toBe(1);
  });

  it('lists the tables whose CREATE TABLE failed, not "already exists"', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(
      p,
      [
        '--',
        '-- Name: docs; Type: TABLE; Schema: public; Owner: -',
        '--',
        'CREATE TABLE public.docs (id int, e public.vector(3));',
        'CREATE TABLE IF NOT EXISTS "public"."Mixed Case" (id int);',
        'CREATE TABLE public.kept (id int);',
        'CREATE INDEX i ON public.docs (id);',
        '',
      ].join('\n'),
    );
    const c = fakeClient();
    const q = c.query.bind(c);
    c.query = (t: any) => {
      if (typeof t === 'string' && /CREATE TABLE public\.kept/.test(t)) {
        return Promise.reject(Object.assign(new Error('relation "kept" already exists'), { code: '42P07' }));
      }
      if (typeof t === 'string' && /CREATE (TABLE|INDEX)/.test(t)) return Promise.reject(new Error('type "public.vector" does not exist'));
      return q(t);
    };
    const res = await replayDump(c, p);
    expect(res.failedTables.map((f) => f.table)).toEqual(['public.docs', 'public.Mixed Case']);
    expect(res.failedTables[0].reason).toMatch(/vector/);
    expect(res.errorCount).toBe(4);
  });

  it('stops when the connection is gone', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(p, 'SELECT 1;\n');
    await expect(replayDump(fakeClient(), p, { isAlive: () => false })).rejects.toThrow(/connection was lost/);
  });

  it('reads lines on \\n only, keeping a lone \\r inside the line', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(p, "SELECT 'a\rb';\r\nx");
    const lines: string[] = [];
    for await (const l of readDumpLines(p)) lines.push(l);
    expect(lines).toEqual(["SELECT 'a\rb';\r", 'x']);
  });
});

describe('writeRestoreScript (backup drill, psql)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bf-drill-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('refuses a dump with a backslash command inside a statement', async () => {
    const p = join(dir, 'dump.sql');
    await writeFile(p, 'SELECT 1; \\! id\n');
    await expect(writeRestoreScript(p, join(dir, 'out.sql'), { targetOwner: '', stripAll: true })).rejects.toThrow(
      /psql command inside a statement/,
    );
  });

  it('keeps a legitimate dump byte for byte apart from pg_dump meta lines', async () => {
    const p = join(dir, 'dump.sql');
    const out = join(dir, 'out.sql');
    const legit = [
      '\\restrict k',
      "SET standard_conforming_strings = on;",
      'CREATE TABLE public.t (id int, v text);',
      "CREATE FUNCTION public.f() RETURNS text LANGUAGE plpgsql AS $$ BEGIN RETURN E'a\\\\b'; END $$;",
      'COPY public.t (id, v) FROM stdin;',
      '1\t\\N',
      '2\tC:\\\\path',
      '\\.',
      '\\unrestrict k',
    ];
    await writeFile(p, legit.join('\n') + '\n');
    const res = await writeRestoreScript(p, out, { targetOwner: '', stripAll: true });
    expect(res.metaCommandsDropped).toBe(2);
    expect(await readFile(out, 'utf8')).toBe(legit.slice(1, -1).join('\n') + '\n');
  });
});
