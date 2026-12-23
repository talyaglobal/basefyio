import { describe, expect, it } from 'vitest';
import messages from '../messages/en/integrations.json';
import { canManageIntegrations, integrationAnchor } from './integration-access';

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
    expect(messages.github.askConnect).toContain('Manage integrations');
  });
});

describe('landing on the integrations section (#380)', () => {
  it('knows the section and the GitHub card, and ignores any other hash', () => {
    expect(integrationAnchor('#integrations')).toBe('integrations');
    expect(integrationAnchor('#integrations-github')).toBe('integrations-github');
    expect(integrationAnchor('')).toBeNull();
    expect(integrationAnchor('#provider_token=x')).toBeNull();
  });

  it('names the owner as the one who can reconnect', () => {
    expect(messages.github.askReconnect).toMatch(/organization owner.*reconnect GitHub/);
  });
});
