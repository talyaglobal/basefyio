jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';
import {
  blankStatements,
  createExtensionIfNotExistsStatements,
} from './sql-migration-hints';
import { findForbiddenSqlPattern } from './sql-guard';

/**
 * #295: a migration from another host starts with CREATE EXTENSION IF NOT EXISTS
 * for an extension the project already has. The SQL editor skips that statement
 * with a notice instead of refusing the whole script; the guard itself is unchanged.
 */
describe('createExtensionIfNotExistsStatements', () => {
  it('finds the IF NOT EXISTS form with its documented options', () => {
    const sql = 'CREATE EXTENSION IF NOT EXISTS vector;\ncreate extension if not exists "pg_trgm" with schema public cascade;\nSELECT 1;';
    const found = createExtensionIfNotExistsStatements(sql);
    expect(found.map((f) => f.name)).toEqual(['vector', 'pg_trgm']);
    expect(sql.slice(found[0].start, found[0].end)).toBe('CREATE EXTENSION IF NOT EXISTS vector;');
  });

  it('folds an unquoted name to lower case and keeps a quoted one', () => {
    expect(createExtensionIfNotExistsStatements('CREATE EXTENSION IF NOT EXISTS Vector').map((f) => f.name)).toEqual(['vector']);
    expect(createExtensionIfNotExistsStatements('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"').map((f) => f.name)).toEqual(['uuid-ossp']);
  });

  it('leaves every other shape to the guard', () => {
    expect(createExtensionIfNotExistsStatements('CREATE EXTENSION vector')).toEqual([]);
    expect(createExtensionIfNotExistsStatements('CREATE EXTENSION IF NOT EXISTS vector; DROP SCHEMA x')).toHaveLength(1);
    expect(createExtensionIfNotExistsStatements('CREATE EXTENSION IF NOT EXISTS vector FROM unpackaged')).toEqual([]);
    expect(createExtensionIfNotExistsStatements("SELECT 'CREATE EXTENSION IF NOT EXISTS vector'")).toEqual([]);
  });

  it('blanking keeps line numbers and leaves nothing the guard would refuse', () => {
    const sql = 'CREATE EXTENSION IF NOT EXISTS vector;\nCREATE TABLE t (id int);';
    const out = blankStatements(sql, createExtensionIfNotExistsStatements(sql));
    expect(out.split('\n')).toHaveLength(2);
    expect(out.length).toBe(sql.length);
    expect(out.trim()).toBe('CREATE TABLE t (id int);');
    expect(findForbiddenSqlPattern(out, 'owner')).toBeNull();
    expect(findForbiddenSqlPattern(sql, 'owner')).toBe('CREATE EXTENSION');
  });
});

function harness(installed: string[]) {
  const client = {
    query: jest.fn().mockResolvedValue({ rows: [], fields: [], rowCount: 0 }),
    release: jest.fn(),
    on: jest.fn(),
    removeListener: jest.fn(),
  };
  const poolQuery = jest.fn(async (_text: string, [names]: [string[]]) => ({
    rows: names.filter((n) => installed.includes(n)).map((extname) => ({ extname })),
  }));
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'p1', teamId: 't1', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 's', dbName: 'db',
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
  (svc as any).getPool = () => ({ connect: async () => client, query: poolQuery });
  return { svc, client, poolQuery };
}

const sentText = (client: { query: jest.Mock }) =>
  client.query.mock.calls.map((c) => (typeof c[0] === 'string' ? c[0] : c[0].text)).join('\n');

describe('SqlService.execute — CREATE EXTENSION IF NOT EXISTS (#295)', () => {
  it('skips it with a notice when the extension is already enabled, and runs the rest', async () => {
    const { svc, client } = harness(['vector']);
    const res: any = await svc.execute('p1', 'CREATE EXTENSION IF NOT EXISTS vector;\nCREATE TABLE docs (id int);', 'u1');
    expect(sentText(client)).toContain('CREATE TABLE docs');
    expect(sentText(client)).not.toMatch(/CREATE EXTENSION/i);
    expect(res.notices[0].message).toMatch(/"vector" is already enabled/);
  });

  it('answers a script that is only the skipped line without touching the database', async () => {
    const { svc, client } = harness(['vector']);
    const res: any = await svc.execute('p1', 'CREATE EXTENSION IF NOT EXISTS vector;', 'u1');
    expect(client.query).not.toHaveBeenCalled();
    expect(res.rows).toEqual([]);
    expect(res.notices).toHaveLength(1);
  });

  it('refuses it with the way to turn the extension on when it is not enabled', async () => {
    const { svc, client } = harness([]);
    await expect(svc.execute('p1', 'CREATE EXTENSION IF NOT EXISTS vector;', 'u1')).rejects.toThrow(
      /"vector" is not enabled.*Database → Extensions/,
    );
    expect(client.query).not.toHaveBeenCalled();
  });

  it('still refuses CREATE EXTENSION without IF NOT EXISTS, even for an enabled extension', async () => {
    const { svc, poolQuery } = harness(['vector']);
    await expect(svc.execute('p1', 'CREATE EXTENSION vector;', 'u1')).rejects.toThrow(/Forbidden SQL operation: CREATE EXTENSION/);
    expect(poolQuery).not.toHaveBeenCalled();
  });

  it('does not skip anything for a public key', async () => {
    const { svc, poolQuery } = harness(['vector']);
    await expect(
      svc.execute('p1', 'CREATE EXTENSION IF NOT EXISTS vector;', undefined, { rls: { role: 'anon' } }),
    ).rejects.toThrow(/Forbidden SQL operation/);
    expect(poolQuery).not.toHaveBeenCalled();
  });
});
