import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnabledLocalesContext } from '../../components/i18n-provider';
import { LanguageDropdown, type LanguageDropdownProps } from '../../components/language-dropdown';
import { HeaderLanguageSwitcher } from '../../components/language-switcher';

const calls = vi.hoisted(() => ({ updateProfile: vi.fn(async () => ({})), refresh: vi.fn(), session: true }));

// A server render has no transitions; the choice is made from the rendered tree afterwards.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useTransition: () => [false, (run: () => void) => run()],
}));
vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string, values?: { name?: string }) => (values?.name ? `${key}: ${values.name}` : key),
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
// The menu is loaded on demand; here its place only has to show what it was given.
vi.mock('next/dynamic', () => ({
  default: () => (props: LanguageDropdownProps) =>
    React.createElement('i', { 'data-menu': props.compact ? 'compact' : 'full', className: props.className }),
}));
vi.mock('@/lib/api', () => ({ api: { auth: { updateProfile: calls.updateProfile } } }));
vi.mock('@/lib/auth', () => ({ hasSession: () => calls.session }));

const withLocales = (enabled: string[], node: React.ReactNode) =>
  renderToStaticMarkup(
    React.createElement(EnabledLocalesContext.Provider, { value: enabled as never }, node),
  );

const bar = (enabled: string[]) =>
  withLocales(
    enabled,
    React.createElement(HeaderLanguageSwitcher, null, React.createElement('span', { className: 'divider' })),
  );

type Node = React.ReactElement<Record<string, unknown>>;
function find(node: unknown, prop: string): Node | undefined {
  if (Array.isArray(node)) return node.map((child) => find(child, prop)).find(Boolean);
  if (!React.isValidElement(node)) return undefined;
  const element = node as Node;
  return prop in element.props ? element : find(element.props.children, prop);
}

/** The compact menu as built for these languages: its markup and the element tree behind it. */
function dropdown(enabled: string[]) {
  let tree: unknown;
  function Probe() {
    tree = LanguageDropdown({ compact: true });
    return tree as React.ReactElement;
  }
  const html = withLocales(enabled, React.createElement(Probe));
  return { html, tree };
}

const base = new Map<string, string>();
beforeEach(() => {
  calls.session = true;
  calls.updateProfile.mockClear();
  calls.refresh.mockClear();
  vi.stubGlobal('document', { cookie: '' });
  vi.stubGlobal('window', { location: { hostname: 'app.basefyio.com', protocol: 'https:' } });
  base.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => base.get(key) ?? null,
    setItem: (key: string, value: string) => void base.set(key, value),
    removeItem: (key: string) => void base.delete(key),
  });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('the language control of the dashboard top bar', () => {
  it('adds nothing while one language is switched on', () => {
    expect(bar(['en'])).toBe('<span class="divider"></span>');
  });

  it('stands before the divider with several, from md up', () => {
    expect(bar(['en', 'de'])).toBe('<i data-menu="compact" class="hidden md:inline-flex"></i><span class="divider"></span>');
  });

  it('shows the short code and is named after the current language, with the list closed', () => {
    const { html } = dropdown(['en', 'de']);
    expect(html).toContain('aria-label="current: English"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('<span>EN</span>');
    expect(html).not.toContain('Deutsch');
  });

  it('writes the cookie, saves the choice to the profile and refreshes', async () => {
    const group = find(dropdown(['en', 'de']).tree, 'onValueChange');
    (group!.props.onValueChange as (code: string) => void)('de');
    await vi.waitFor(() => expect(calls.updateProfile).toHaveBeenCalledWith({ locale: 'de' }));
    expect(document.cookie).toMatch(/^bf_locale=de;/);
    expect(calls.refresh).toHaveBeenCalled();
    // Cookie and account agree now, so the next load leaves both alone.
    await vi.waitFor(() => expect(base.get('bf_locale_base')).toBe('de'));
  });

  it('signed out, writes the cookie only and leaves it to the next sign-in to save it', () => {
    calls.session = false;
    base.set('bf_locale_base', 'de');
    const group = find(dropdown(['en', 'de']).tree, 'onValueChange');
    (group!.props.onValueChange as (code: string) => void)('de');
    expect(document.cookie).toMatch(/^bf_locale=de;/);
    expect(calls.updateProfile).not.toHaveBeenCalled();
    expect(base.size).toBe(0);
  });
});
