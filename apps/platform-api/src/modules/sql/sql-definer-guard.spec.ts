// SqlService imports ProjectsService only for its type and DI token (see sql.service.rls-claims.spec.ts).
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { SqlService } from './sql.service';
import { ANON_DEFINER_FUNCTIONS_SQL, referencedNames } from './sql-definer-guard';

describe('referencedNames (#534)', () => {
  it('collects words and quoted identifiers, lower-cased', () => {
    const names = referencedNames('select public."QA_Definer_Count"(), Other_Fn(1) from t');
    expect(names).toEqual(expect.arrayContaining(['select', 'public', 'qa_definer_count', 'other_fn', 'from', 't']));
  });

  it('decodes Unicode-escaped identifiers', () => {
    expect(referencedNames('select U&"\\0071a_definer_count"()')).toContain('qa_definer_count');
  });

  it('reads names inside string literals (a user function could run the text)', () => {
    expect(referencedNames("select run_text('select qa_definer_count()')")).toContain('qa_definer_count');
    expect(referencedNames("select run_text($q$select \"qa_definer_count\"()$q$)")).toContain('qa_definer_count');
  });

  it('cuts names to 63 bytes, as Postgres does', () => {
    const fn = 'f'.repeat(63);
    expect(referencedNames(`select ${fn}xyz()`)).toContain(fn);
  });

  it('ignores comments', () => {
    expect(referencedNames('select 1 -- qa_definer_count()\n/* other_fn */')).not.toContain('qa_definer_count');
  });
});

function harness(catalogRows: Array<{ schema: string; name: string }>) {
  const client = {
    query: jest.fn(async (sql: unknown, _params?: unknown) => {
      const text = typeof sql === 'string' ? sql : (sql as { text: string }).text;
      if (text === ANON_DEFINER_FUNCTIONS_SQL) return { rows: catalogRows, fields: [], rowCount: catalogRows.length };
      return { rows: [], fields: [], rowCount: 0 };
    }),
    release: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  };
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'secret', dbName: 'db',
      }),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
    sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
  };
  const svc = new SqlService(
    prisma as any,
    {} as any,
    { append: jest.fn().mockResolvedValue(undefined) } as any,
    { enqueueJob: jest.fn() } as any,
    { ensureRlsBootstrap: jest.fn() } as any,
  );
  (svc as any).getPool = () => ({ connect: async () => client });
  const texts = () => client.query.mock.calls.map(([q]) => (typeof q === 'string' ? q : (q as { text: string }).text));
  return { svc, client, texts };
}

const DEFINER = [{ schema: 'public', name: 'qa_definer_count' }];

describe('SqlService.execute — SECURITY DEFINER on the anon key (#534)', () => {
  const saved = process.env.ANON_SQL_DEFINER_CHECK;
  afterEach(() => {
    if (saved === undefined) delete process.env.ANON_SQL_DEFINER_CHECK;
    else process.env.ANON_SQL_DEFINER_CHECK = saved;
  });

  it('refuses with 403 and never sends the statement', async () => {
    const { svc, client, texts } = harness(DEFINER);
    const run = svc.execute('p1', 'select public.qa_definer_count()', undefined, { rls: { role: 'anon' } });
    await expect(run).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.execute('p1', 'select public.qa_definer_count()', undefined, { rls: { role: 'anon' } }),
    ).rejects.toThrow(/SECURITY DEFINER function public\.qa_definer_count.*GRANT EXECUTE ON FUNCTION public\.qa_definer_count TO anon/);
    const sent = texts();
    expect(sent.some((t) => /qa_definer_count\(\)/.test(t) && t !== ANON_DEFINER_FUNCTIONS_SQL)).toBe(false);
    expect(sent).toContain('ROLLBACK');
    // The catalog is read as anon: after the role switch, with the statement's names.
    const roleAt = sent.indexOf('SET LOCAL ROLE "anon"');
    const checkAt = sent.indexOf(ANON_DEFINER_FUNCTIONS_SQL);
    expect(roleAt).toBeGreaterThanOrEqual(0);
    expect(checkAt).toBeGreaterThan(roleAt);
    const params = client.query.mock.calls[checkAt][1] as unknown as string[][];
    expect(params[0]).toEqual(expect.arrayContaining(['public', 'qa_definer_count']));
  });

  it('runs the statement when it names no such function', async () => {
    const { svc, texts } = harness([]);
    await svc.execute('p1', 'select count(*) from public.qa_sec', undefined, { rls: { role: 'anon' } });
    expect(texts().some((t) => /qa_sec/.test(t) && t !== ANON_DEFINER_FUNCTIONS_SQL)).toBe(true);
  });

  it('leaves a signed-in user, the service key and the dashboard alone, as the rpc route does', async () => {
    for (const opts of [
      { rls: { role: 'authenticated' as const, jwtClaims: { sub: 'u1' } } },
      { rls: { role: 'service_role' as const } },
      undefined,
    ]) {
      const { svc, texts } = harness(DEFINER);
      await svc.execute('p1', 'select public.qa_definer_count()', opts ? undefined : 'u1', opts);
      expect(texts()).not.toContain(ANON_DEFINER_FUNCTIONS_SQL);
    }
  });

  it('ANON_SQL_DEFINER_CHECK=log admits the statement (documented opt-out)', async () => {
    process.env.ANON_SQL_DEFINER_CHECK = 'log';
    const { svc, texts } = harness(DEFINER);
    await svc.execute('p1', 'select public.qa_definer_count()', undefined, { rls: { role: 'anon' } });
    expect(texts().some((t) => /qa_definer_count\(\)/.test(t) && t !== ANON_DEFINER_FUNCTIONS_SQL)).toBe(true);
  });
});

describe('referencedNames fail-closed cap (SEC-54)', () => {
  it('refuses a statement padded past the name cap instead of returning a partial list', () => {
    const pad = Array.from({ length: 6000 }, (_, i) => `w${i}`).join(', ');
    expect(() => referencedNames(`select ${pad}, public.secret_fn()`)).toThrow(/too large/);
  });
  it('matches a non-ASCII uppercase name with Unicode and with ASCII-only folding (SEC-55)', () => {
    const names = referencedNames('select "ÉCOLE_Fn"()');
    expect(names).toContain('école_fn');
    expect(names).toContain('École_fn');
  });
});
