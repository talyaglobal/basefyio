import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import consoleShell from '../messages/en/consoleShell.json';
import { consoleTitle, CONSOLE_ROUTES, formatConsoleTitle, MANAGE_TAB_KEYS, type ConsoleTitleText } from './console-titles';

const t = createTranslator({ locale: 'en', messages: { consoleShell }, namespace: 'consoleShell' }) as unknown as ConsoleTitleText;
const nav = consoleShell.nav as unknown as Record<string, string>;

describe('consoleTitle', () => {
  it('names every console route as the sidebar does', () => {
    for (const [href, key] of Object.entries(CONSOLE_ROUTES)) {
      expect(consoleTitle(t, href)).toBe(`${nav[key]} · basefyio console`);
    }
    const { groups: _groups, ...items } = consoleShell.nav;
    expect(Object.values(CONSOLE_ROUTES)).toEqual(Object.keys(items));
  });

  it('handles trailing slashes and unknown routes', () => {
    expect(consoleTitle(t, '/console/storage/')).toBe('Storage · basefyio console');
    expect(consoleTitle(t, '/console/storage/deep/link')).toBe('Storage · basefyio console');
    expect(consoleTitle(t, '/console/nope')).toBe('basefyio console');
    expect(formatConsoleTitle(t, null)).toBe('basefyio console');
  });

  it('adds the admin tab on /console/manage', () => {
    expect(consoleTitle(t, '/console/manage')).toBe('Users & billing · basefyio console');
    expect(consoleTitle(t, '/console/manage', 'tab=users')).toBe('Users & billing · basefyio console');
    expect(consoleTitle(t, '/console/manage', 'tab=plans')).toBe('Pricing plans · Users & billing · basefyio console');
    expect(consoleTitle(t, '/console/manage', 'tab=teams')).toBe('Organizations · Users & billing · basefyio console');
    expect(consoleTitle(t, '/console/manage', 'tab=organizations')).toBe(
      'Organizations · Users & billing · basefyio console',
    );
    expect(consoleTitle(t, '/console/manage', 'tab=bogus')).toBe('Users & billing · basefyio console');
  });

  it('has a label for every admin tab key', () => {
    for (const key of Object.values(MANAGE_TAB_KEYS)) {
      expect((consoleShell.title.manage as Record<string, string>)[key]).toBeTruthy();
    }
  });

  it('names a project page after the project once it is known', () => {
    expect(consoleTitle(t, '/console/projects/abc')).toBe('Projects · basefyio console');
    expect(consoleTitle(t, '/console/projects/abc', '', 'Acme API')).toBe('Acme API · Projects · basefyio console');
  });
});
