import { PolicyGatewayService } from './policy-gateway.service';

const gateway = (tool?: Record<string, unknown>) => {
  const chain: any = { from: () => chain, where: () => chain, limit: async () => (tool ? [tool] : []) };
  return new PolicyGatewayService({ select: () => chain } as any);
};
const ctx = { projectId: 'p1', agentId: 'a1' };

describe('PolicyGatewayService', () => {
  it('denies a tool nobody registered', async () => {
    await expect(gateway().evaluate('x', ctx)).resolves.toMatchObject({ allowed: false, reasonCode: 'TOOL_NOT_REGISTERED' });
  });

  it('denies a switched-off tool, even with the opt-in', async () => {
    await expect(
      gateway({ enabled: false, mutating: true }).evaluate('x', { ...ctx, allowMutating: true }),
    ).resolves.toMatchObject({ allowed: false, reasonCode: 'TOOL_DISABLED' });
  });

  it('allows a tool that changes data only after an explicit opt-in', async () => {
    const g = gateway({ enabled: true, mutating: true });
    await expect(g.evaluate('x', ctx)).resolves.toMatchObject({ allowed: false, reasonCode: 'MUTATING_TOOL_NOT_ALLOWED' });
    await expect(g.evaluate('x', { ...ctx, allowMutating: false })).resolves.toMatchObject({ allowed: false });
    await expect(g.evaluate('x', { ...ctx, allowMutating: true })).resolves.toEqual({ allowed: true });
  });

  it('allows a tool that only reads', async () => {
    await expect(gateway({ enabled: true, mutating: false }).evaluate('x', ctx)).resolves.toEqual({ allowed: true });
  });
});
