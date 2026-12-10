import { ProjectDatabaseService } from './project-database.service';
import { LOCK_STATEMENT_STATS_SQL } from './statement-stats-access';

describe('pg_stat_statements access (#408)', () => {
  const enable = async (name: string) => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const service = Object.create(ProjectDatabaseService.prototype) as ProjectDatabaseService;
    jest
      .spyOn(service, 'withProjectDb')
      .mockImplementation(async (_p, _u, fn: any) => fn({ query }));
    await service.setExtension('p1', 'u1', { name, enabled: true });
    return query.mock.calls.map((c) => c[0] as string);
  };

  it('closes the views in the same query that creates the extension', async () => {
    const calls = await enable('pg_stat_statements');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('CREATE EXTENSION IF NOT EXISTS "pg_stat_statements";');
    expect(calls[0]).toContain(LOCK_STATEMENT_STATS_SQL);
  });

  it('leaves other extensions alone', async () => {
    expect(await enable('pg_trgm')).toEqual(['CREATE EXTENSION IF NOT EXISTS "pg_trgm"']);
  });

  it('revokes from PUBLIC and every shared request role', () => {
    expect(LOCK_STATEMENT_STATS_SQL).toContain('FROM PUBLIC');
    expect(LOCK_STATEMENT_STATS_SQL).toContain("('anon', 'authenticated', 'service_role')");
  });
});
