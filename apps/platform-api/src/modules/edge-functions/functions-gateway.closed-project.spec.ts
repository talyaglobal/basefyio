import { PROJECT_CLOSED_MESSAGES, projectDeactivated, projectActivating } from '../../common/project-hold';
import { invokeThroughGateway } from '../mcp/mcp-functions-invoke';
import { FunctionsGatewayService } from './functions-gateway.service';

/** What the key guard throws for a closed project, as a function's caller reads it. */
function relayed(err: unknown) {
  const gateway = new FunctionsGatewayService({} as any, { get: () => undefined } as any, {} as any, {} as any, {} as any, {} as any, {} as any) as any;
  const headers: Record<string, string> = {};
  const res: any = { status: jest.fn(), setHeader: (k: string, v: string) => (headers[k] = v), end: jest.fn() };
  gateway.sendRelay(res, gateway.toRelay(err));
  return { status: res.status.mock.calls[0][0], headers, body: JSON.parse(res.end.mock.calls[0][0]) };
}

describe('a function of a closed project, called with a key', () => {
  it('stays closed: 423 project_deactivated with the reason, not a crashed function', () => {
    const out = relayed(projectDeactivated('plan_limit'));
    expect(out.status).toBe(423);
    expect(out.body).toEqual({ code: 'project_deactivated', message: PROJECT_CLOSED_MESSAGES.plan_limit });
  });

  it('is being opened: 503 project_activating with Retry-After', () => {
    const out = relayed(projectActivating());
    expect([out.status, out.body.code, out.headers['retry-after']]).toEqual([503, 'project_activating', '5']);
  });
});

it('invoke_function over MCP is a person\'s session: it does not open a deactivated project', async () => {
  const gateway = { handle: jest.fn() };
  const project = { anonKey: 'a', serviceKey: 's', status: 'PAUSED', deactivatedAt: new Date() };
  const prisma = { project: { findFirst: jest.fn().mockResolvedValue(project) } };
  const call = invokeThroughGateway(gateway as any, prisma as any, { projectId: 'p1', slug: 'hello', key: 'anon', method: 'GET' });
  await expect(call).rejects.toMatchObject({ status: 423 });
  expect(gateway.handle).not.toHaveBeenCalled();
});
