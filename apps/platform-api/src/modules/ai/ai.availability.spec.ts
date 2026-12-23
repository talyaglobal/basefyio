import { AiService } from './ai.service';
import { AI_PLAN_MESSAGE, EntitlementService } from '../entitlement/entitlement.service';

/** #301 / #352: the panel learns before the first message whether the assistant answers here. */
function make(opts: { canUseAi: boolean; platformKey?: boolean; byok?: unknown }) {
  const prisma = {
    teamMember: { findUnique: jest.fn(async ({ where }: any) => ({ teamId: where.teamId_userId.teamId })) }, user: { findUnique: jest.fn().mockResolvedValue({ activeTeamId: 'team-active' }) },
    project: { findFirst: jest.fn().mockResolvedValue({ teamId: 'team-of-project' }) },
  };
  const entitlements = { teamCanUseAi: jest.fn().mockResolvedValue(opts.canUseAi) };
  const svc: any = new AiService(
    { get: (k: string) => (k === 'openai.apiKey' && opts.platformKey !== false ? 'sk-test' : undefined) } as any,
    prisma as any,
    {} as any,
    entitlements as any,
  );
  if (opts.byok !== undefined) svc.byok = { runtimeFor: jest.fn().mockResolvedValue(opts.byok) };
  return { svc: svc as AiService, entitlements };
}

describe('AiService.availability', () => {
  it('Free plan: not available, with the plan code and the upgrade message', async () => {
    const { svc, entitlements } = make({ canUseAi: false });
    await expect(svc.availability('u1', 'p1')).resolves.toEqual({
      available: false,
      code: 'AI_PLAN_REQUIRED',
      message: AI_PLAN_MESSAGE,
    });
    expect(entitlements.teamCanUseAi).toHaveBeenCalledWith('team-of-project');
  });

  it('Pro plan: available', async () => {
    const { svc } = make({ canUseAi: true });
    await expect(svc.availability('u1')).resolves.toEqual({ available: true });
  });

  it("a project's own key replaces the plan gate", async () => {
    const { svc, entitlements } = make({ canUseAi: false, byok: { provider: 'openai', apiKey: 'k' } });
    await expect(svc.availability('u1', 'p1')).resolves.toEqual({ available: true });
    expect(entitlements.teamCanUseAi).not.toHaveBeenCalled();
  });

  it('an unreadable own key and a platform without a key say so', async () => {
    await expect(make({ canUseAi: true, byok: { unreadable: true } }).svc.availability('u1', 'p1')).resolves.toMatchObject({
      available: false,
      code: 'AI_KEY_UNREADABLE',
    });
    await expect(make({ canUseAi: true, platformKey: false }).svc.availability('u1')).resolves.toMatchObject({
      available: false,
      code: 'AI_NOT_CONFIGURED',
    });
  });
});

describe('the chat refusal carries a code', () => {
  it('assertTeamCanUseAi answers 403 AI_PLAN_REQUIRED', async () => {
    const svc = new EntitlementService({ subscription: { findUnique: jest.fn().mockResolvedValue(null) } } as any);
    const err = await svc.assertTeamCanUseAi('t1').catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(err.getResponse()).toMatchObject({ code: 'AI_PLAN_REQUIRED', message: AI_PLAN_MESSAGE });
    expect(err.message).toBe(AI_PLAN_MESSAGE);
  });
});
