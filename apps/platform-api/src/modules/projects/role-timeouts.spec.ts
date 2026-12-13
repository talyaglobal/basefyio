import { Pool } from 'pg';
import { ProjectsService } from './projects.service';
import { missingRoleTimeouts, roleTimeoutStatements, ROLE_TIMEOUTS } from './role-timeouts';

jest.mock('pg', () => {
  const query = jest.fn();
  const end = jest.fn(async () => undefined);
  return { Pool: jest.fn(() => ({ query, end })), __query: query };
});

/** #450: session limits on the login roles of new projects. */
describe('role timeouts', () => {
  const query = (jest.requireMock('pg') as any).__query as jest.Mock;
  beforeEach(() => {
    query.mockReset();
    (Pool as unknown as jest.Mock).mockClear();
  });

  it('are 60 s per statement and 5 min idle in a transaction', () => {
    expect(ROLE_TIMEOUTS).toEqual([
      { name: 'statement_timeout', value: '60s' },
      { name: 'idle_in_transaction_session_timeout', value: '5min' },
    ]);
    expect(roleTimeoutStatements('kb_user_1')).toEqual([
      `ALTER ROLE "kb_user_1" SET statement_timeout = '60s'`,
      `ALTER ROLE "kb_user_1" SET idle_in_transaction_session_timeout = '5min'`,
    ]);
    expect(roleTimeoutStatements('a"b')[0]).toContain('"a""b"');
  });

  it('only fills in what a role lacks, never a value already chosen', () => {
    expect(missingRoleTimeouts(null)).toEqual(ROLE_TIMEOUTS);
    expect(missingRoleTimeouts(['statement_timeout=5min'])).toEqual([ROLE_TIMEOUTS[1]]);
    expect(missingRoleTimeouts(['statement_timeout=60s', 'idle_in_transaction_session_timeout=5min'])).toEqual([]);
  });

  function svc() {
    const s: any = Object.create(ProjectsService.prototype);
    s.logger = { warn: jest.fn() };
    return s;
  }
  const target = { host: 'h', port: 5432, user: 'admin', password: 'x' };

  it('writes both settings on every given role of a new project', async () => {
    query.mockResolvedValue({ rows: [] });
    await svc().applyNewRoleTimeouts(target, ['kb_user_1', null, 'kb_user_1_readonly']);
    expect(query.mock.calls.map((c) => c[0])).toEqual([
      ...roleTimeoutStatements('kb_user_1'),
      ...roleTimeoutStatements('kb_user_1_readonly'),
    ]);
    expect(Pool).toHaveBeenCalledWith(expect.objectContaining({ host: 'h', database: 'postgres' }));
  });

  it('never fails the create', async () => {
    query.mockRejectedValue(new Error('permission denied'));
    const s = svc();
    await expect(s.applyNewRoleTimeouts(target, ['kb_user_1'])).resolves.toBeUndefined();
    expect(s.logger.warn).toHaveBeenCalled();
  });
});
