import { describe, expect, it } from 'vitest';
import { CONNECT_GITHUB_ASK_NOTE, canManageIntegrations } from './integration-access';

describe('canManageIntegrations', () => {
  const perms = { ADMIN: { canManageIntegrations: true }, MEMBER: { canManageIntegrations: false } };

  it('always allows owners', () => {
    expect(canManageIntegrations('OWNER', null)).toBe(true);
    expect(canManageIntegrations('OWNER', perms)).toBe(true);
  });

  it('follows the role permissions for other roles', () => {
    expect(canManageIntegrations('ADMIN', perms)).toBe(true);
    expect(canManageIntegrations('MEMBER', perms)).toBe(false);
  });

  it('denies when role or permissions are unknown', () => {
    expect(canManageIntegrations(undefined, perms)).toBe(false);
    expect(canManageIntegrations('ADMIN', null)).toBe(false);
    expect(canManageIntegrations('ADMIN', {})).toBe(false);
  });

  it('names who to ask', () => {
    expect(CONNECT_GITHUB_ASK_NOTE).toContain('Manage integrations');
  });
});
