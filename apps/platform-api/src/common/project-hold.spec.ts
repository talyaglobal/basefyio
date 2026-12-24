import { isProjectHeld, projectDeactivated } from './project-hold';

describe('isProjectHeld (#314)', () => {
  it('a project a team member deactivated is held; an idle-slept one is not', () => {
    expect(isProjectHeld({ status: 'PAUSED', deactivatedAt: new Date() })).toBe(true);
    expect(isProjectHeld({ status: 'PAUSED', deactivatedAt: null })).toBe(false);
    expect(isProjectHeld({ status: 'PAUSED' })).toBe(false);
    expect(isProjectHeld({ status: 'ACTIVE', deactivatedAt: null })).toBe(false);
    expect(isProjectHeld({ status: 'DEACTIVATED' })).toBe(true);
    expect(isProjectHeld(null)).toBe(false);
  });

  it('answers 423 with a code a client can test for', () => {
    const err = projectDeactivated();
    expect(err.getStatus()).toBe(423);
    expect(err.getResponse()).toMatchObject({ code: 'project_deactivated' });
  });

  it.each(['plan_limit', 'downgrade_scheduled', 'organization_suspended', 'sign_in_missing'] as const)('says why it stays closed: %s', (reason) => {
    const body = projectDeactivated(reason).getResponse() as any;
    expect(body).toMatchObject({ statusCode: 423, code: 'project_deactivated', details: { reason } });
    expect(body.message).toMatch(/could not activate it: /);
  });
});
