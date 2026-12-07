import { ProjectDeactivatedException, isProjectHeld } from './project-hold';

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
    const err = new ProjectDeactivatedException();
    expect(err.getStatus()).toBe(423);
    expect(err.getResponse()).toMatchObject({ code: 'project_deactivated' });
  });
});
