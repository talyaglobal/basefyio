jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlService } from './sql.service';

// The service decides whether to paginate (wrap in a subselect) or send a
// script verbatim. It must see a lone CR as the end of a `--` comment, as
// Postgres does, or a second statement goes out unnoticed.
describe('SqlService.isMultiStatement — CR ends a -- comment', () => {
  const svc = Object.create(SqlService.prototype) as { isMultiStatement(q: string): boolean };

  it.each([
    'VALUES (1) --\r;SET ROLE service_role',
    'VALUES (1) -- x\r\n;SET ROLE service_role',
    'VALUES (1) -- x\n;SET ROLE service_role',
    "INSERT INTO t VALUES (1) --\r;SELECT set_config('request.jwt.claims', '{}', true)",
  ])('flags %j as multi-statement', (sql) => {
    expect(svc.isMultiStatement(sql)).toBe(true);
  });

  it.each(['SELECT 1 -- a\r', 'SELECT 1;', "SELECT ';' -- ;\r", 'SELECT $$;$$'])('keeps %j single', (sql) => {
    expect(svc.isMultiStatement(sql)).toBe(false);
  });
});
