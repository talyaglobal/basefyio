import { createElement as h } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installTinyDom, mount, textOf } from './support/tiny-dom';
import advisorRules from '../../messages/en/advisorRules.json';
import advisors from '../../messages/en/advisors.json';
import common from '../../messages/en/common.json';
import errors from '../../messages/en/errors.json';

installTinyDom();

const world = vi.hoisted(() => ({ report: {} as object }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/contexts/project-context', () => ({ useProject: () => ({ project: { id: 'p1', databaseType: 'SQL' } }) }));
vi.mock('@/lib/api', () => ({ api: { projects: { advisors: async () => world.report } } }));

const { ProjectAdvisorsPanel } = await import('@/components/project-advisors-panel');
const { useServerTexts } = await import('@/lib/i18n/use-server-texts');

const at = async (locale: string, messages: object, child: ReturnType<typeof h>) =>
  (await mount(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC' } as never, child))).container;

afterEach(() => vi.clearAllMocks());

describe('the Advisors page', () => {
  const finding = {
    id: 'no_primary_key:public.logs', ruleId: 'no_primary_key', severity: 'info', category: 'performance',
    title: 'Table without a primary key', detail: 'English detail', entity: 'public.logs',
    fixSql: 'ALTER TABLE public.logs ADD PRIMARY KEY (id);', docsHint: 'English hint', params: {},
  };

  it('shows a finding in the language of the page, its SQL as it is, and an unknown rule in English', async () => {
    world.report = {
      generatedAt: '2026-12-01T10:00:00.000Z',
      counts: {},
      findings: [finding, { ...finding, id: 'x', ruleId: 'brand_new', title: 'A new rule' }],
      skippedRules: [{ ruleId: 'unused_index', reason: 'timed out', code: 'TIMED_OUT' }],
    };
    const german = { ...advisorRules, no_primary_key: { title: 'Tabelle ohne Schluessel', detail: '{entity} hat keinen.', hint: 'Hinweis' } };
    const text = textOf(await at('de', { advisors, advisorRules: german, common, errors }, h(ProjectAdvisorsPanel, { projectId: 'p1' })));
    expect(text).toContain('Tabelle ohne Schluessel');
    expect(text).toContain('public.logs hat keinen.');
    expect(text).toContain('Hinweis');
    expect(text).toContain('ALTER TABLE public.logs ADD PRIMARY KEY (id);');
    expect(text).toContain('A new rule');
    expect(text).toContain('English detail');
    expect(text).toContain('Some checks could not run: Unused index (timed out).');
  });
});

describe('useServerTexts', () => {
  const LINE = '1 selected table(s) no longer exist at the source: a.';
  const code = { code: 'SELECTED_TABLES_GONE', params: { count: 1, tables: 'a' } };
  function Line({ active }: { active?: boolean }) {
    return h('p', null, useServerTexts(active).text(LINE, code));
  }

  it('downloads the texts only when they are wanted, then writes the line again', async () => {
    const waiting = await at('ja', { common }, h(Line, { active: false }));
    expect(textOf(waiting)).toBe(LINE);
    // No such language file here: the catalog's English, not a key and not an error.
    const root = await at('eo', { common }, h(Line, {}));
    await vi.waitFor(() => expect(textOf(root)).toBe('1 selected table no longer exists at the source: a.'));
  });
});
