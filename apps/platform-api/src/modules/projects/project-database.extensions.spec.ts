import { ALLOWED_EXTENSIONS, ProjectDatabaseService } from './project-database.service';

describe('ALLOWED_EXTENSIONS', () => {
  it('lets a customer enable postgis', () => {
    expect(ALLOWED_EXTENSIONS.has('postgis')).toBe(true);
  });

  it('still refuses extensions outside the list', () => {
    expect(ALLOWED_EXTENSIONS.has('plpython3u')).toBe(false);
  });
});

describe('setExtension: tablefunc', () => {
  function service() {
    const prisma = { project: { findFirst: jest.fn().mockResolvedValue({ dbUser: 'kb_user_x' }) } };
    const svc = new ProjectDatabaseService(prisma as any, {} as any);
    const queries: string[] = [];
    jest.spyOn(svc, 'withProjectDb').mockImplementation(async (_p, _u, fn) =>
      fn({ query: async (q: string) => { queries.push(q); return { rows: [] }; } } as any),
    );
    return { svc, queries };
  }

  it('takes crosstab and connectby away from the browser roles in the same statement (N1)', async () => {
    const { svc, queries } = service();
    await svc.setExtension('p1', 'u1', { name: 'tablefunc', enabled: true });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/^CREATE EXTENSION IF NOT EXISTS "tablefunc";/);
    expect(queries[0]).toContain("e.extname = 'tablefunc'");
    expect(queries[0]).toContain('FROM anon, authenticated');
    expect(queries[0]).toContain('TO "kb_user_x"');
  });

  it('leaves other extensions as a plain CREATE EXTENSION', async () => {
    const { svc, queries } = service();
    await svc.setExtension('p1', 'u1', { name: 'pg_trgm', enabled: true });
    expect(queries).toEqual(['CREATE EXTENSION IF NOT EXISTS "pg_trgm"']);
  });
});
