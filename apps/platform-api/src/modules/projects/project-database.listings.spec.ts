import { ProjectDatabaseService, COLUMNS_LIMIT } from './project-database.service';

/**
 * The read-only Database tabs (#41): Schemas, Enums, Columns and the Postgres
 * roles list. They run fixed catalog queries as the project's own login; the
 * roles one must never become a listing of the server-wide roles catalog.
 */

function harness(rows: unknown[] = []) {
  const client = { query: jest.fn().mockResolvedValue({ rows }) };
  const prisma = {
    projectExtraRole: { findMany: jest.fn().mockResolvedValue([{ roleName: 'kb_xr_0123456789' }]) },
  };
  const svc = new ProjectDatabaseService(prisma as any, {} as any);
  const withProjectDb = jest.fn(async (_p: string, _u: string | undefined, fn: any, asAdmin?: boolean) => {
    expect(asAdmin).toBeFalsy(); // never the platform admin connection
    return fn(client);
  });
  (svc as any).withProjectDb = withProjectDb;
  return { svc, client, prisma, withProjectDb };
}

describe('ProjectDatabaseService.listRoles', () => {
  it('lists a closed set of roles, never the whole catalog', async () => {
    const { svc, client, prisma } = harness();
    await svc.listRoles('p1', 'u1');
    expect(prisma.projectExtraRole.findMany).toHaveBeenCalledWith({
      where: { projectId: 'p1' },
      select: { roleName: true },
    });
    const [sql, params] = client.query.mock.calls[0];
    expect(params).toEqual([['kb_xr_0123456789']]);
    // Every row must match one of these; there is no unfiltered branch.
    const where = sql.slice(sql.indexOf('WHERE'), sql.indexOf(')\n        SELECT'));
    expect(where).toContain('r.rolname = current_user');
    expect(where).toContain("r.rolname IN ('anon', 'authenticated', 'service_role')");
    expect(where).toContain('r.rolname = ANY($1::text[])');
    expect(where).toContain("pg_has_role(current_user, r.oid, 'MEMBER')");
    expect(where).not.toMatch(/\bOR\s+TRUE\b/i);
  });

  it('never reads a password', async () => {
    const { svc, client } = harness();
    await svc.listRoles('p1', 'u1');
    const sql: string = client.query.mock.calls[0][0];
    expect(sql).not.toMatch(/rolpassword|pg_authid|pg_shadow/);
    expect(sql).not.toMatch(/SELECT\s+r\.\*/);
  });

  it('only names memberships among the visible roles', async () => {
    const { svc, client } = harness();
    await svc.listRoles('p1', 'u1');
    expect(client.query.mock.calls[0][0]).toContain('JOIN visible g ON g.oid = m.roleid');
  });
});

describe('ProjectDatabaseService schemas, enums and columns', () => {
  it('leaves out the system schemas', async () => {
    const { svc, client } = harness();
    await svc.listSchemas('p1', 'u1');
    await svc.listEnums('p1', 'u1');
    await svc.listColumns('p1', 'u1');
    for (const [sql] of client.query.mock.calls) {
      expect(sql).toContain("NOT IN ('pg_catalog', 'information_schema', 'pg_toast')");
    }
  });

  it('caps the column list and says when it is partial', async () => {
    const many = Array.from({ length: COLUMNS_LIMIT + 1 }, (_, i) => ({ name: `c${i}` }));
    const { svc, client } = harness(many);
    const r = await svc.listColumns('p1', 'u1');
    expect(client.query.mock.calls[0][1]).toEqual([COLUMNS_LIMIT + 1]);
    expect(r.partial).toBe(true);
    expect(r.columns).toHaveLength(COLUMNS_LIMIT);
  });

  it('is not partial below the cap', async () => {
    const { svc } = harness([{ name: 'id' }]);
    await expect(svc.listColumns('p1', 'u1')).resolves.toEqual({ columns: [{ name: 'id' }], partial: false });
  });
});
