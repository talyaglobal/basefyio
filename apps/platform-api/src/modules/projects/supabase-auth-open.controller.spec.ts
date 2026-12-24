jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('./supabase-auth-compat.service', () => ({ SupabaseAuthCompatService: class {} }));

import { projectDeactivated } from '../../common/project-hold';
import { SupabaseAuthOpenController } from './supabase-auth-open.controller';

function build(project: Record<string, unknown> | null, outcome: 'open' | 'gone' | Error = 'open') {
  const prisma: any = { project: { findFirst: jest.fn(async () => project) } };
  const auth: any = { authorizeUrl: jest.fn(async () => 'https://auth.example.com/realms/r/protocol/openid-connect/auth') };
  const wake: any = { ensureOpen: jest.fn(async () => { if (outcome instanceof Error) throw outcome; return outcome; }) };
  const res: any = { redirect: jest.fn() };
  const req: any = {};
  const ctl = new SupabaseAuthOpenController(prisma, auth, wake);
  return {
    auth, wake, res, req,
    byKey: () => ctl.authorize(req, res, 'github', undefined, undefined, undefined, undefined, 'anon'),
    byPath: () => ctl.authorize(req, res, 'github', undefined, undefined, undefined, undefined, undefined, undefined, 'p1'),
  };
}

describe('GET /auth/v1/authorize on a closed project', () => {
  const held = { id: 'p1', supabaseCompat: true, status: 'PAUSED', deactivatedAt: new Date(), keycloakRealm: 'r' };

  it.each([
    ['a team member deactivated', held],
    ['the idle sweep put to sleep', { ...held, deactivatedAt: null }],
  ])('the anon key opens a project %s, then the browser goes on to sign in', async (_, project) => {
    const { byKey, wake, auth, res } = build(project);
    await byKey();
    expect(wake.ensureOpen).toHaveBeenCalledWith(project, 'sign_in');
    expect(wake.ensureOpen.mock.invocationCallOrder[0]).toBeLessThan(auth.authorizeUrl.mock.invocationCallOrder[0]);
    expect(res.redirect).toHaveBeenCalledWith(302, expect.stringContaining('https://auth.example.com'));
  });

  it('answers 423 when it stays closed and does not start the OAuth flow', async () => {
    const { byKey, auth, res, req } = build(held, projectDeactivated('plan_limit'));
    await expect(byKey()).rejects.toMatchObject({ status: 423, response: { code: 'project_deactivated' } });
    expect(auth.authorizeUrl).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
    expect(req.projectStayedClosed).toBe(true);
  });

  it('the project path alone opens nothing (#314): project ids are not secret', async () => {
    const { byPath, wake, auth, req } = build(held);
    await expect(byPath()).rejects.toMatchObject({ code: 'project_deactivated', status: 423 });
    expect(wake.ensureOpen).not.toHaveBeenCalled();
    expect(auth.authorizeUrl).not.toHaveBeenCalled();
    expect(req.projectStayedClosed).toBe(true);
  });

  it('a project without auth/v1 is not opened by it', async () => {
    const { byKey, wake } = build({ ...held, supabaseCompat: false });
    await expect(byKey()).rejects.toMatchObject({ status: 404 });
    expect(wake.ensureOpen).not.toHaveBeenCalled();
  });
});
