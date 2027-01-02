import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DATA_API_DISABLED } from '../../common/guards/data-api.guard';

// SqlService imports ProjectsService only for its type and DI token. Loading
// the real module here would drag in the Keycloak admin client (ESM), which
// this unit test neither needs nor can transform. The harness injects a mock.
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

/**
 * Parameters, and the reason they exist.
 *
 * `sql-guard.ts` scans the statement it is given — string literals included,
 * because a literal is where a smuggled `COPY` would hide. The cost was paid by
 * ordinary text: a value written into the SQL was refused as the operation it
 * happened to name, and a caller storing the sentence "myfyio copy would post
 * there" could not write its row at all.
 *
 * These tests hold both halves of the fix: a value never reaches the statement
 * (so the guard never reads it), and the statement is still scanned exactly as
 * before (so a real `COPY` is still refused).
 */

interface FakeClient {
  query: jest.Mock;
  on: jest.Mock;
  removeListener: jest.Mock;
  release: jest.Mock;
}

// The statement goes out as a config object (rowMode: 'array'); SET ROLE etc. as plain strings.
const sent = (c: { query: jest.Mock }, i: number): { text: string; values?: unknown[] } => {
  const a = c.query.mock.calls[i];
  return typeof a[0] === 'string' ? { text: a[0], values: a[1] } : a[0];
};

function harness(queryResult: unknown = { rows: [], fields: [], rowCount: 0 }) {
  const client: FakeClient = {
    query: jest.fn().mockResolvedValue(queryResult),
    release: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  };
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1',
        teamId: 't1',
        dbHost: 'h',
        dbPort: 5432,
        dbUser: 'u',
        dbPassword: 'secret',
        dbName: 'db',
      }),
    },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
    sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const embedding = { enqueueJob: jest.fn() };

  const projectsService = { ensureRlsBootstrap: jest.fn() };
  const svc = new SqlService(
    prisma as any,
    {} as any,
    activity as any,
    embedding as any,
    projectsService as any,
  );
  // The pool is the one dependency that needs a live database; everything this
  // file is about happens on the way to it.
  (svc as any).getPool = () => ({ connect: async () => client });

  return { svc, client, prisma, activity };
}

describe('SqlService.execute — values travel apart from the statement', () => {
  it('sends the values beside the SQL, and never inside it', async () => {
    const { svc, client } = harness();

    await svc.execute('p1', 'SELECT * FROM t WHERE note = $1', 'u1', {
      params: ['page load'],
    });

    const { text: text, values: values } = sent(client, 0);
    expect(text).toContain('$1');
    expect(text).not.toContain('page load');
    expect(values).toEqual(['page load']);
  });

  it('accepts a value that names a forbidden operation', async () => {
    // The regression this change exists for: the guard reads the statement, and
    // the statement no longer carries the sentence.
    const { svc, client } = harness();

    await expect(
      svc.execute('p1', 'UPDATE t SET error = $1 WHERE id = $2', 'u1', {
        params: ['myfyio copy would post there', 7],
      }),
    ).resolves.toBeDefined();

    expect(sent(client, 0).values).toEqual([
      'myfyio copy would post there',
      7,
    ]);
  });

  it('still refuses a forbidden operation written in the statement', async () => {
    const { svc, client } = harness();

    await expect(
      svc.execute('p1', "COPY t FROM PROGRAM 'sh'", 'u1', { params: ['x'] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('sends a parameterless query exactly as it did before', async () => {
    const { svc, client } = harness();

    await svc.execute('p1', 'SELECT 1', 'u1');

    expect(sent(client, 0).values).toBeUndefined();
  });

  it('gives the count query the same values', async () => {
    const { svc, client } = harness();

    await svc.execute('p1', 'SELECT * FROM t WHERE a = $1', 'u1', {
      params: ['v'],
      countTotal: true,
    });

    // The statement, its count, and the reset before the connection goes back.
    expect(client.query).toHaveBeenCalledTimes(3);
    const { text: countText, values: countValues } = sent(client, 1);
    expect(countText).toContain('COUNT(*)');
    expect(countValues).toEqual(['v']);
  });

  it('keeps the placeholders when it wraps a SELECT for pagination', async () => {
    const { svc, client } = harness();

    await svc.execute('p1', 'SELECT * FROM t WHERE a = $1', 'u1', {
      params: ['v'],
      limit: 10,
    });

    const { text } = sent(client, 0);
    expect(text).toContain('_bf_paged');
    expect(text).toContain('$1');
  });

  it('runs a data-modifying WITH once instead of re-running it for every page', async () => {
    const { svc, client } = harness();

    await svc.execute('p1', 'WITH moved AS (DELETE FROM t RETURNING *) SELECT * FROM moved', 'u1', { page: 2 });

    expect(sent(client, 0).text).not.toContain('_bf_paged');
  });

  it('still pages a read-only WITH, even when a column is called updated_at', async () => {
    const { svc, client } = harness();

    await svc.execute('p1', 'WITH x AS (SELECT updated_at FROM t) SELECT * FROM x', 'u1');

    expect(sent(client, 0).text).toContain('_bf_paged');
  });

  it('refuses parameters with a multi-statement script, before touching the database', async () => {
    const { svc, client } = harness();

    await expect(
      svc.execute('p1', 'SELECT $1; SELECT 2', 'u1', { params: ['a'] }),
    ).rejects.toThrow(/single statement/);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('refuses more parameters than Postgres can bind', async () => {
    const { svc, client } = harness();

    await expect(
      svc.execute('p1', 'SELECT 1', 'u1', {
        params: new Array(65536).fill('x'),
      }),
    ).rejects.toThrow(/65535/);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('writes the statement to the audit log, and none of the values', async () => {
    // A parameter is where a password or a customer's message ends up. The
    // audit log records what was run, which is the statement.
    const { svc, prisma, activity } = harness();

    await svc.execute('p1', 'UPDATE t SET secret = $1', 'u1', {
      params: ['hunter2'],
    });

    const audited = JSON.stringify(prisma.sqlAuditLog.create.mock.calls);
    expect(audited).toContain('UPDATE t SET secret = $1');
    expect(audited).not.toContain('hunter2');
    expect(JSON.stringify(activity.append.mock.calls)).not.toContain('hunter2');
  });
});

/**
 * Who the statement runs as.
 *
 * A dashboard editor (no rls context) runs as the database owner, exactly as
 * before. An API-key caller runs inside a transaction that switches to the
 * key's role first, so RLS governs the statement — the public anon key can read
 * what policy allows and, holding no write grant, can write nothing.
 */
describe('SqlService.execute — runs under the caller role', () => {
  function roleHarness(opts?: { denySetRoleOnce?: boolean }) {
    let setRoleCalls = 0;
    const calls: string[] = [];
    const client = {
      query: jest.fn(async (sql: any) => {
        calls.push(typeof sql === 'string' ? sql : (sql as any).text);
        if (/^SET LOCAL ROLE/.test(sql)) {
          setRoleCalls++;
          if (opts?.denySetRoleOnce && setRoleCalls === 1) {
            const e: any = new Error('permission denied to set role');
            e.code = '42501';
            throw e;
          }
        }
        return { rows: [], fields: [], rowCount: 0 };
      }),
      release: jest.fn(),
      on: jest.fn(),
      removeListener: jest.fn(),
    };
    const prisma = {
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432,
          dbUser: 'u', dbPassword: 'secret', dbName: 'db',
        }),
      },
      teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
      sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
    };
    const activity = { append: jest.fn().mockResolvedValue(undefined) };
    const embedding = { enqueueJob: jest.fn() };
    const projectsService = { ensureRlsBootstrap: jest.fn().mockResolvedValue(undefined) };
    const svc = new SqlService(
      prisma as any, {} as any, activity as any, embedding as any, projectsService as any,
    );
    (svc as any).getPool = () => ({ connect: async () => client });
    return { svc, client, calls, projectsService };
  }

  it('switches to the anon role inside a transaction for an API-key call', async () => {
    const { svc, calls } = roleHarness();
    await svc.execute('p1', 'SELECT * FROM t', undefined, {
      rls: { role: 'anon' },
    });
    expect(calls).toContain('BEGIN');
    expect(calls).toContain('SET LOCAL ROLE "anon"');
    expect(calls).toContain('COMMIT');
    expect(calls.some((c) => c.includes("set_config('request.jwt.role'"))).toBe(true);
    // The role switch must come before the statement runs.
    expect(calls.indexOf('SET LOCAL ROLE "anon"')).toBeLessThan(
      calls.findIndex((c) => c.includes('FROM t')),
    );
  });

  it('carries the role for an authenticated API-key call', async () => {
    const { svc, calls } = roleHarness();
    await svc.execute('p1', 'SELECT 1', undefined, {
      rls: { role: 'authenticated', jwtClaims: { sub: 'user-1' } },
    });
    expect(calls).toContain('SET LOCAL ROLE "authenticated"');
  });

  it('does NOT switch role for a dashboard user (owner path unchanged)', async () => {
    const { svc, calls } = roleHarness();
    await svc.execute('p1', 'SELECT 1', 'u1');
    expect(calls.some((c) => c.startsWith('SET LOCAL ROLE'))).toBe(false);
    expect(calls).not.toContain('BEGIN');
  });

  it('bootstraps once and retries when SET ROLE is denied, never falling back to owner', async () => {
    const { svc, calls, projectsService } = roleHarness({ denySetRoleOnce: true });
    await svc.execute('p1', 'SELECT 1', undefined, { rls: { role: 'anon' } });
    expect(projectsService.ensureRlsBootstrap).toHaveBeenCalledWith('p1');
    // Two SET ROLE attempts: the denied one and the post-heal retry.
    expect(calls.filter((c) => c === 'SET LOCAL ROLE "anon"').length).toBe(2);
    // A ROLLBACK for the failed first attempt.
    expect(calls).toContain('ROLLBACK');
  });

  // The claims are written while the connection is still the owner, so the
  // database can deny set_config to anon / authenticated without breaking this.
  it('writes every claim before it drops to the key role', async () => {
    const { svc, calls } = roleHarness();
    await svc.execute('p1', 'SELECT 1', undefined, {
      rls: { role: 'authenticated', jwtClaims: { sub: 'user-1' } },
    });
    const roleAt = calls.indexOf('SET LOCAL ROLE "authenticated"');
    expect(roleAt).toBeGreaterThan(-1);
    const lastSetConfig = calls.map((c, i) => (c.includes('set_config') ? i : -1)).reduce((a, b) => Math.max(a, b));
    expect(lastSetConfig).toBeGreaterThan(-1);
    expect(lastSetConfig).toBeLessThan(roleAt);
  });

  // A role or setting written at session level during a keyed call (ts_stat ran
  // set_config('role', …, false) in the reported bypass) must not outlive the
  // request on a connection the owner's SQL editor borrows next.
  it('puts the session back before the connection returns to the pool', async () => {
    const { svc, calls, client } = roleHarness();
    await svc.execute('p1', 'SELECT 1', undefined, { rls: { role: 'anon' } });
    const reset = calls.indexOf(SqlService.SESSION_RESET_SQL);
    expect(reset).toBeGreaterThan(calls.indexOf('COMMIT'));
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('resets after a failed keyed statement too, and destroys a connection it cannot reset', async () => {
    const { svc, calls, client } = roleHarness();
    client.query.mockImplementation(async (sql: any) => {
      const text = typeof sql === 'string' ? sql : sql.text;
      calls.push(text);
      if (text.includes('FROM t')) throw Object.assign(new Error('boom'), { code: '42P01' });
      if (text.startsWith('SET SESSION AUTHORIZATION')) throw new Error('reset failed');
      return { rows: [], fields: [], rowCount: 0 };
    });
    await expect(svc.execute('p1', 'SELECT * FROM t', undefined, { rls: { role: 'anon' } })).rejects.toThrow();
    expect(calls).toContain('ROLLBACK');
    expect(calls).toContain(SqlService.SESSION_RESET_SQL);
    expect(client.release).toHaveBeenCalledWith(true);
  });

  // N2: `SELECT … INTO TEMP users` from the anon key left a temp table on the pooled
  // connection that shadowed public.users for every later borrower.
  it('drops temp tables and session advisory locks before the connection returns to the pool', () => {
    expect(SqlService.SESSION_RESET_SQL).toMatch(/^SET SESSION AUTHORIZATION DEFAULT; RESET ALL;/);
    expect(SqlService.SESSION_RESET_SQL).toContain('DISCARD TEMP');
    expect(SqlService.SESSION_RESET_SQL).toContain('pg_advisory_unlock_all()');
    // Never DISCARD ALL: DEALLOCATE ALL would break node-pg's named prepared statements.
    expect(SqlService.SESSION_RESET_SQL).not.toContain('DISCARD ALL');
  });

  it('puts the connection of an owner run back to how it logged in', async () => {
    const { svc, calls } = roleHarness();
    await svc.execute('p1', 'SELECT 1', 'u1');
    expect(calls[calls.length - 1]).toMatch(/^ROLLBACK; .*RESET ALL/);
  });
});

describe('SqlService.execute — columns that share a name', () => {
  it('keeps every value: the repeat is renamed, not overwritten', async () => {
    const { svc, client } = harness({
      rows: [['20', '10']],
      fields: [{ name: 'count', dataTypeID: 20 }, { name: 'count', dataTypeID: 20 }],
      rowCount: 1,
    });

    const res = await svc.execute('p1', 'SELECT count(*), count(*) FILTER (WHERE a) FROM t', 'u1');

    expect(client.query.mock.calls[0][0].rowMode).toBe('array');
    expect(res.rows).toEqual([{ count: '20', count_1: '10' }]);
    expect(res.fields?.map((f) => f.name)).toEqual(['count', 'count_1']);
  });
});

describe('SqlService.execute — a script that cannot be paged is still bounded', () => {
  const big = (n: number) => ({
    rows: Array.from({ length: n }, (_, i) => [i]),
    fields: [{ name: 'n', dataTypeID: 23 }],
    rowCount: n,
  });

  it('cuts every result set of a multi-statement script to 1000 rows and says so', async () => {
    const { svc } = harness([big(5000), big(3)]);
    const r: any = await svc.execute('p1', 'select n from t; select 1', 'u1');
    expect(r.paginated).toBe(false);
    expect(r.capped).toBe(true);
    expect(r.resultSets[0].rows).toHaveLength(1000);
    expect(r.resultSets[1].rows).toHaveLength(3);
    expect(r.rowCount).toBe(3);
  });

  it('does not flag a small script', async () => {
    const { svc } = harness([big(2), big(3)]);
    const r: any = await svc.execute('p1', 'select 1; select 2', 'u1');
    expect(r.capped).toBe(false);
  });
});

describe('sqlErrorDetails', () => {
  const { sqlErrorDetails } = jest.requireActual('./sql.service') as typeof import('./sql.service');

  it('turns a 1-based position into a line and column of the caller\'s SQL', () => {
    const q = 'select 1;\nselect * from no_such_table_xyz';
    const d = sqlErrorDetails({ code: '42P01', position: '25' }, q);
    expect(d).toMatchObject({ code: '42P01', position: 25, line: 2, column: 15 });
  });

  it('removes the wrapper this service put in front of a paged SELECT', () => {
    const d = sqlErrorDetails({ position: '30' }, 'select * from no_such_table_xyz', 15);
    expect(d).toMatchObject({ position: 15, line: 1, column: 15 });
  });

  it('leaves out the location when Postgres gave none', () => {
    const d = sqlErrorDetails({ code: '23505', detail: 'Key (id)=(1) already exists.' }, 'insert into t values (1)');
    expect(d).toEqual({ code: '23505', detail: 'Key (id)=(1) already exists.' });
  });

  it('replaces the generic cast hint on uuid = text with the auth.uid() step (#295)', () => {
    const d = sqlErrorDetails(
      { code: '42883', message: 'operator does not exist: uuid = text', hint: 'You might need to add explicit type casts.' },
      'select * from notes where user_id = auth.uid()',
    );
    expect(String(d.hint)).toMatch(/Switch to uuid/);
  });

  it('keeps the Postgres hint when there is no better one', () => {
    const d = sqlErrorDetails({ code: '42601', message: 'syntax error', hint: 'pg hint' }, 'selec 1');
    expect(d.hint).toBe('pg hint');
  });
});

describe('SqlService.execute — notices and error position', () => {
  it('returns RAISE NOTICE messages raised while the statement ran', async () => {
    const { svc, client } = harness();
    client.on.mockImplementation((_ev: string, fn: (n: unknown) => void) => {
      client.query.mockImplementationOnce(async () => {
        fn({ severity: 'NOTICE', message: 'hello-42' });
        return { rows: [], fields: [], rowCount: 0 };
      });
    });
    const r: any = await svc.execute('p1', "do $$ begin raise notice 'hello-%', 42; end $$;", 'u1');
    expect(r.notices).toEqual([{ severity: 'NOTICE', message: 'hello-42' }]);
    expect(client.removeListener).toHaveBeenCalled();
  });

  it('warns about a view created without security_invoker (#296)', async () => {
    const { svc } = harness();
    const r: any = await svc.execute('p1', 'create view public.open_todos as select 1 as id', 'u1');
    expect(r.notices).toEqual([
      expect.objectContaining({ severity: 'WARNING', hint: expect.stringContaining('ALTER VIEW public.open_todos SET (security_invoker = true)') }),
    ]);
    const ok: any = await svc.execute('p1', 'create view v with (security_invoker = true) as select 1', 'u1');
    expect(ok.notices).toEqual([]);
  });

  it('carries line and column in the error body', async () => {
    const { svc, client } = harness();
    client.query.mockRejectedValue(Object.assign(new Error('relation "x" does not exist'), { code: '42P01', position: '29' }));
    // paged SELECT: wrapper is 15 characters, so the caller's position is 14 -> column 14
    await expect(svc.execute('p1', 'select * from x', 'u1')).rejects.toMatchObject({
      response: { details: { code: '42P01', line: 1, column: 14 } },
    });
  });
});

describe('SqlService.execute — read-only path (AI Agent mode, #157)', () => {
  it('runs a read inside BEGIN READ ONLY and always rolls back', async () => {
    const { svc, client } = harness({ rows: [{ n: 1 }], fields: [{ name: 'n', dataTypeID: 23 }], rowCount: 1 });
    await svc.execute('p1', 'SELECT 1 AS n', 'u1', { readOnly: true });
    const texts = client.query.mock.calls.map((c) => (typeof c[0] === 'string' ? c[0] : c[0].text));
    expect(texts[0]).toBe('BEGIN READ ONLY');
    expect(texts[texts.length - 1]).toBe('ROLLBACK');
  });

  it.each([
    ['CREATE TABLE posts (id int)', 'CREATE'],
    ['INSERT INTO posts VALUES (1)', 'INSERT'],
    ['ALTER TABLE posts ENABLE ROW LEVEL SECURITY', 'ALTER'],
    ['SELECT 1; DELETE FROM posts', 'more than one statement'],
  ])('refuses %s before it reaches the database', async (sql, found) => {
    const { svc, client } = harness();
    await expect(svc.execute('p1', sql, 'u1', { readOnly: true })).rejects.toThrow(BadRequestException);
    await expect(svc.execute('p1', sql, 'u1', { readOnly: true })).rejects.toThrow(found);
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe('SqlService.execute — which runs tell open Data editors to reload (#149)', () => {
  it.each([
    ['SELECT 1', 'sql.executed'],
    ['UPDATE notes SET body = $1', 'sql.changed'],
    ['CREATE TABLE notes (id int)', 'sql.changed'],
  ])('%s is logged as %s', async (sql, kind) => {
    const { svc, activity } = harness();
    await svc.execute('p1', sql, 'u1', sql.startsWith('UPDATE') ? { params: ['x'] } : undefined);
    expect(activity.append).toHaveBeenCalledWith('p1', expect.objectContaining({ kind }));
  });
});

describe('SqlService.execute — the log keeps no quoted values (#27)', () => {
  it('replaces string literals in the logged statement', async () => {
    const { svc, activity } = harness();
    await svc.execute('p1', "insert into notes(body) values ('secret text')", 'u1');
    const detail = (activity.append.mock.calls as any)[0][1].detail as string;
    expect(detail).toContain("values ('…')");
    expect(detail).not.toContain('secret text');
  });
});

describe('SqlService.execute — public-key containment switch', () => {
  const build = () => {
    const client = { query: jest.fn(async () => ({ rows: [], fields: [], rowCount: 0 })), release: jest.fn(), on: jest.fn(), removeListener: jest.fn() };
    const prisma: any = {
      project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 's', dbName: 'db' }) },
      teamMember: { findUnique: jest.fn() },
      sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
    };
    const svc = new SqlService(prisma, {} as any, { append: jest.fn().mockResolvedValue(undefined) } as any, { enqueueJob: jest.fn() } as any, { ensureRlsBootstrap: jest.fn() } as any);
    (svc as any).getPool = () => ({ connect: async () => client });
    return { svc, prisma, client };
  };
  afterEach(() => { delete process.env.SQL_PUBLIC_KEYS_BLOCKED; });

  it.each(['anon', 'authenticated'] as const)('refuses %s before touching the database when on', async (role) => {
    process.env.SQL_PUBLIC_KEYS_BLOCKED = 'on';
    const { svc, prisma, client } = build();
    await expect(svc.execute('p1', 'SELECT 1', undefined, { rls: { role } })).rejects.toThrow(/Public API keys cannot run raw SQL/);
    expect(prisma.project.findFirst).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  it('still allows service_role when on', async () => {
    process.env.SQL_PUBLIC_KEYS_BLOCKED = 'on';
    const { svc } = build();
    await expect(svc.execute('p1', 'SELECT 1', undefined, { rls: { role: 'service_role' } })).resolves.toBeDefined();
  });

  it('allows anon when off (default) and records the role in the audit user', async () => {
    const { svc, prisma } = build();
    await svc.execute('p1', 'SELECT 1', undefined, { rls: { role: 'anon' } });
    expect(prisma.sqlAuditLog.create.mock.calls[0][0].data.userId).toBe('sdk:anon');
  });
});

describe("SqlService.execute — a project's Data API off closes raw SQL to keys (#315)", () => {
  const build = (dataApiEnabled?: boolean | null) => {
    const client = { query: jest.fn(async () => ({ rows: [], fields: [], rowCount: 0 })), release: jest.fn(), on: jest.fn(), removeListener: jest.fn() };
    const prisma: any = {
      project: { findFirst: jest.fn().mockResolvedValue({ id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 's', dbName: 'db', dataApiEnabled }) },
      teamMember: { findUnique: jest.fn().mockResolvedValue({ id: 'm1' }) },
      sqlAuditLog: { create: jest.fn().mockResolvedValue({ id: 'a1' }) },
    };
    const svc = new SqlService(prisma, {} as any, { append: jest.fn().mockResolvedValue(undefined) } as any, { enqueueJob: jest.fn() } as any, { ensureRlsBootstrap: jest.fn() } as any);
    (svc as any).getPool = () => ({ connect: async () => client });
    return { svc, prisma, client };
  };

  it.each(['anon', 'authenticated', 'service_role'] as const)('refuses an API-key (%s) call with 403 DATA_API_DISABLED, before any statement runs', async (role) => {
    const { svc, client } = build(false);
    const err = await svc.execute('p1', 'SELECT 1', undefined, { rls: { role } }).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'DATA_API_DISABLED', message: DATA_API_DISABLED });
    expect(client.query).not.toHaveBeenCalled();
  });

  it('still lets a dashboard team member (JWT, no rls) use the SQL editor when the Data API is off', async () => {
    const { svc } = build(false);
    await expect(svc.execute('p1', 'SELECT 1', 'u1')).resolves.toBeDefined();
  });

  it.each([true, null, undefined])('lets an API-key call through when dataApiEnabled is %s', async (flag) => {
    const { svc } = build(flag as boolean | null);
    await expect(svc.execute('p1', 'SELECT 1', undefined, { rls: { role: 'anon' } })).resolves.toBeDefined();
  });
});
