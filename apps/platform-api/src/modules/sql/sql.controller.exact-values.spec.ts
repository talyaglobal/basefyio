jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { SqlController } from './sql.controller';

/** Applications read the long-standing value formats; only a dashboard session gets the exact ones. */
describe('SqlController.execute exact values', () => {
  const run = async (req: Record<string, unknown>) => {
    const execute = jest.fn().mockResolvedValue({});
    const controller: SqlController = Object.create(SqlController.prototype);
    Object.assign(controller, { sqlService: { execute } });
    await controller.execute({ projectId: 'p1', query: 'select 1' } as any, req as any, { sub: 'u1' } as any);
    return execute.mock.calls[0][3].exactValues;
  };
  const headers = { 'x-basefyio-values': 'exact' };

  it('follows the header for a signed-in member', async () => {
    expect(await run({ headers })).toBe(true);
    expect(await run({ headers: {} })).toBe(false);
  });

  it('ignores it for a project key', async () => {
    expect(await run({ headers, apiKeyPayload: { dbRole: 'anon', jwtClaims: {} } })).toBe(false);
  });
});
