jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./supabase-auth-compat.service', () => ({ SupabaseAuthCompatService: class {} }));

import { SupabaseAuthOpenController } from './supabase-auth-open.controller';

function build(project: Record<string, unknown> | null) {
  const prisma: any = { project: { findFirst: jest.fn(async () => project) } };
  const auth: any = { authorizeUrl: jest.fn(async () => 'https://auth.example.com/realms/r/protocol/openid-connect/auth') };
  const res: any = { redirect: jest.fn() };
  return { ctl: new SupabaseAuthOpenController(prisma, auth), auth, res };
}

describe('GET /auth/v1/authorize on a deactivated project (#314)', () => {
  const held = { id: 'p1', supabaseCompat: true, status: 'PAUSED', deactivatedAt: new Date() };

  it('answers 423 project_deactivated by anon key and does not start the OAuth flow', async () => {
    const { ctl, auth, res } = build(held);
    await expect(ctl.authorize({} as any, res, 'github', undefined, undefined, undefined, undefined, 'anon')).rejects.toMatchObject({
      code: 'project_deactivated',
      status: 423,
    });
    expect(auth.authorizeUrl).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('answers 423 by project path header too', async () => {
    const { ctl, auth } = build(held);
    await expect(
      ctl.authorize({} as any, { redirect: jest.fn() } as any, 'github', undefined, undefined, undefined, undefined, undefined, undefined, 'p1'),
    ).rejects.toMatchObject({ status: 423 });
    expect(auth.authorizeUrl).not.toHaveBeenCalled();
  });

  it('still redirects for an idle-slept project (PAUSED without deactivatedAt)', async () => {
    const { ctl, res } = build({ ...held, deactivatedAt: null });
    await ctl.authorize({} as any, res, 'github', undefined, undefined, undefined, undefined, 'anon');
    expect(res.redirect).toHaveBeenCalledWith(302, expect.stringContaining('https://auth.example.com'));
  });
});
