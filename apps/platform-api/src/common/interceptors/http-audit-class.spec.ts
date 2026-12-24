import { classifyHttpAudit } from './http-audit-class';

const P = '3f2c6d3e-1b1a-4c5e-9d2b-0a1b2c3d4e5f';

describe('classifyHttpAudit (#188)', () => {
  it('keeps a plain successful read LOW and names the resource', () => {
    expect(classifyHttpAudit({ method: 'GET', path: '/api/projects', success: true, statusCode: 200 })).toEqual({
      severity: 'LOW', event: null, resourceType: 'projects', resourceId: null,
    });
  });

  it('does not call a failed GET an attack: 404 is LOW, a refused read MEDIUM', () => {
    expect(classifyHttpAudit({ method: 'GET', path: `/api/projects/${P}`, success: false, statusCode: 404 }).severity).toBe('LOW');
    expect(classifyHttpAudit({ method: 'GET', path: `/api/projects/${P}`, success: false, statusCode: 403 }).severity).toBe('MEDIUM');
  });

  it('keeps a refused write HIGH and an ordinary successful write MEDIUM', () => {
    expect(classifyHttpAudit({ method: 'DELETE', path: '/api/teams/t1', success: false, statusCode: 403 }).severity).toBe('HIGH');
    expect(classifyHttpAudit({ method: 'PATCH', path: `/api/projects/${P}`, success: true, statusCode: 200 }).severity).toBe('MEDIUM');
  });

  it('flags a permanent project deletion CRITICAL with its id and event', () => {
    expect(classifyHttpAudit({ method: 'DELETE', path: `/api/projects/${P}/permanent`, success: true, statusCode: 204 })).toEqual({
      severity: 'CRITICAL', event: 'project.deleted.permanent', resourceType: 'project', resourceId: P,
    });
  });

  it('marks a refused sensitive action as failed but just as serious', () => {
    const c = classifyHttpAudit({ method: 'DELETE', path: `/api/projects/${P}/permanent`, success: false, statusCode: 403 });
    expect(c.severity).toBe('CRITICAL');
    expect(c.event).toBe('project.deleted.permanent.failed');
  });

  it.each([
    ['POST', `/api/account/api-tokens/${P}/roll`, 'api_token.rolled', 'HIGH', 'api_token'],
    ['DELETE', `/api/account/api-tokens/${P}`, 'api_token.revoked', 'HIGH', 'api_token'],
    ['POST', `/api/projects/${P}/deactivate`, 'project.deactivated', 'HIGH', 'project'],
    ['PUT', `/api/projects/${P}/auth/config`, 'auth_config.updated', 'HIGH', 'auth_config'],
    ['PATCH', `/api/projects/${P}/db-password`, 'project.db_password.reset', 'HIGH', 'database_password'],
    ['PUT', `/api/projects/${P}/extensions`, 'extension.changed', 'MEDIUM', 'extension'],
    ['DELETE', `/api/projects/${P}`, 'project.deleted', 'HIGH', 'project'],
    ['POST', '/api/auth/mobile/exchange', 'user.device.signed_in', 'MEDIUM', 'device'],
    ['DELETE', `/api/mobile/v1/devices/${P}`, 'user.device.signed_out', 'MEDIUM', 'device'],
  ])('%s %s is %s', (method, path, event, severity, resourceType) => {
    expect(classifyHttpAudit({ method, path, success: true, statusCode: 200 })).toMatchObject({ event, severity, resourceType });
  });

  it.each([
    ['POST', `/api/teams/${P}/invites`, 'team.invite.created', 'MEDIUM'],
    ['POST', `/api/teams/invites/${P}/accept`, 'team.invite.accepted', 'MEDIUM'],
    ['DELETE', `/api/teams/${P}/invites/inv-1`, 'team.invite.cancelled', 'MEDIUM'],
    ['PATCH', `/api/teams/${P}/members/u-1/role`, 'team.member.role_changed', 'HIGH'],
    ['DELETE', `/api/teams/${P}/members/u-1`, 'team.member.removed', 'HIGH'],
    ['POST', `/api/teams/${P}/transfer-ownership`, 'team.ownership.transferred', 'HIGH'],
  ])('team event %s %s is %s (#428)', (method, path, event, severity) => {
    expect(classifyHttpAudit({ method, path, success: true, statusCode: 200 })).toMatchObject({ event, severity, resourceType: 'team' });
  });

  it('records a data document purge as its own HIGH event, and a plain delete stays an ordinary write', () => {
    const base = `/api/v1/projects/${P}/data/orders/doc-1`;
    expect(classifyHttpAudit({ method: 'DELETE', path: `${base}?purge=true`, success: true, statusCode: 204 })).toMatchObject({
      severity: 'HIGH', event: 'data.document.purged', resourceType: 'data_document', resourceId: P,
    });
    expect(classifyHttpAudit({ method: 'DELETE', path: `${base}?purge=true`, success: false, statusCode: 404 }).event).toBe('data.document.purged.failed');
    expect(classifyHttpAudit({ method: 'DELETE', path: base, success: true, statusCode: 204 }).event).toBeNull();
    expect(classifyHttpAudit({ method: 'DELETE', path: `${base}?purge=false`, success: true, statusCode: 204 }).event).toBeNull();
    expect(classifyHttpAudit({ method: 'GET', path: `${base}?purge=true`, success: true }).event).toBeNull();
  });

  it('records an entity rename as its own MEDIUM event (a failed one keeps the suffix)', () => {
    const path = `/api/v1/projects/${P}/entities/orders/rename`;
    expect(classifyHttpAudit({ method: 'POST', path, success: true, statusCode: 200 })).toMatchObject({
      severity: 'MEDIUM', event: 'data.entity.renamed', resourceType: 'data_entity',
    });
    expect(classifyHttpAudit({ method: 'POST', path, success: false, statusCode: 409 }).event).toBe('data.entity.renamed.failed');
    expect(classifyHttpAudit({ method: 'POST', path: `/api/v1/projects/${P}/entities/orders/fields`, success: true }).event).toBeNull();
  });

  it('names the resource behind a project sub-route', () => {
    expect(classifyHttpAudit({ method: 'POST', path: `/api/projects/${P}/branches`, success: true }).resourceType).toBe('branch');
    expect(classifyHttpAudit({ method: 'POST', path: `/api/projects/${P}/storage/buckets`, success: true }).resourceType).toBe('storage');
  });

  it('records careers erasure, purge and publishing as their own events; plain careers writes stay ordinary', () => {
    expect(classifyHttpAudit({ method: 'DELETE', path: `/api/admin/careers/applications/${P}`, success: true, statusCode: 200 })).toMatchObject({
      event: 'careers.application.deleted', severity: 'HIGH', resourceType: 'job_application', resourceId: P,
    });
    expect(classifyHttpAudit({ method: 'POST', path: '/api/admin/careers/applications/purge-expired', success: true, statusCode: 201 })).toMatchObject({
      event: 'careers.applications.purged', severity: 'HIGH',
    });
    expect(classifyHttpAudit({ method: 'POST', path: `/api/admin/careers/postings/${P}/publish`, success: true, statusCode: 201 })).toMatchObject({
      event: 'careers.posting.published', resourceType: 'job_posting', resourceId: P,
    });
    expect(classifyHttpAudit({ method: 'DELETE', path: `/api/admin/careers/postings/${P}`, success: true, statusCode: 200 }).event).toBeNull();
    expect(classifyHttpAudit({ method: 'POST', path: `/api/admin/careers/applications/${P}/notes`, success: true, statusCode: 201 }).event).toBeNull();
  });
});
