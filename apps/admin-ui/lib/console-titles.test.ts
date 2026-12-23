import { describe, expect, it } from 'vitest';
import { consoleTitle, CONSOLE_TITLES, formatConsoleTitle, MANAGE_TAB_TITLES } from './console-titles';
import { consoleMetadata } from './console-metadata';

describe('consoleTitle', () => {
  it('names every console route', () => {
    for (const [href, label] of Object.entries(CONSOLE_TITLES)) {
      expect(consoleTitle(href)).toBe(`${label} · basefyio console`);
    }
  });

  it('handles trailing slashes and unknown routes', () => {
    expect(consoleTitle('/console/storage/')).toBe('Storage · basefyio console');
    expect(consoleTitle('/console/storage/deep/link')).toBe('Storage · basefyio console');
    expect(consoleTitle('/console/nope')).toBe('basefyio console');
  });

  it('adds the admin tab on /console/manage', () => {
    expect(consoleTitle('/console/manage')).toBe('Users & billing · basefyio console');
    expect(consoleTitle('/console/manage', 'tab=users')).toBe('Users & billing · basefyio console');
    expect(consoleTitle('/console/manage', 'tab=plans')).toBe('Pricing plans · Users & billing · basefyio console');
    expect(consoleTitle('/console/manage', 'tab=teams')).toBe('Organizations · Users & billing · basefyio console');
    expect(consoleTitle('/console/manage', 'tab=organizations')).toBe(
      'Organizations · Users & billing · basefyio console',
    );
    expect(consoleTitle('/console/manage', 'tab=bogus')).toBe('Users & billing · basefyio console');
  });

  it('has a label for every admin tab key', () => {
    for (const key of ['plans', 'teams', 'rootAlerts', 'audit', 'permissions', 'deletionReasons', 'searchConsole', 'analytics', 'stripe', 'quickbooks', 'emailReports', 'infraCosts']) {
      expect(MANAGE_TAB_TITLES[key]).toBeTruthy();
    }
  });

  it('names a project page after the project once it is known', () => {
    expect(consoleTitle('/console/projects/abc')).toBe('Projects · basefyio console');
    expect(consoleTitle('/console/projects/abc', '', 'Acme API')).toBe('Acme API · Projects · basefyio console');
  });
});

describe('consoleMetadata', () => {
  it('uses an absolute title so the root "| basefyio beta" template does not apply', () => {
    expect(consoleMetadata('/console/storage').title).toEqual({ absolute: 'Storage · basefyio console' });
    expect(formatConsoleTitle(null)).toBe('basefyio console');
  });
});
