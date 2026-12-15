import { liveChangeFor } from './live-change';

describe('liveChangeFor', () => {
  it('ignores reads', () => expect(liveChangeFor('GET', '/api/projects/p1/backup')).toBeNull());
  it('maps a project area', () =>
    expect(liveChangeFor('POST', '/api/projects/p1/branches?x=1')).toEqual({ scope: 'project', id: 'p1', area: 'branches' }));
  it('maps the project itself', () =>
    expect(liveChangeFor('PATCH', '/api/projects/p1')).toEqual({ scope: 'project', id: 'p1', area: 'project' }));
  it('skips high-volume areas', () => expect(liveChangeFor('POST', '/api/projects/p1/sql')).toBeNull());
  it('maps team writes to the team channel', () =>
    expect(liveChangeFor('DELETE', '/api/teams/t1/members/u1')).toEqual({ scope: 'team', id: 't1', area: 'members' }));
  it('maps account writes to the user channel', () =>
    expect(liveChangeFor('POST', '/api/account/api-tokens')).toEqual({ scope: 'user', area: 'account' }));
  it('ignores unknown paths', () => expect(liveChangeFor('POST', '/api/auth/login')).toBeNull());
});
