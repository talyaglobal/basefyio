import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import consoleGuide from '../../messages/en/consoleGuide.json';
import pageGuide from '../../messages/en/pageGuide.json';
import { PAGE_GUIDES, PAGE_GUIDE_VALUES, fallbackGuide, resolvePageGuide, type PageGuide } from '../page-guides';
import { messageList } from '../i18n/message-list';

const t = createTranslator({ locale: 'en', messages: { pageGuide, consoleGuide } });
/** The English texts a guide shows, read the way the panel reads them. */
function textOf(g: PageGuide) {
  const at = g.id === 'admin' ? 'consoleGuide.admin' : `pageGuide.pages.${g.id}`;
  const one = (path: string) => (t as unknown as (path: string) => string)(path);
  const list = (name: string) => messageList(t, `${at}.${name}`, PAGE_GUIDE_VALUES).map((line) => line.text);
  return {
    title: one(`${at}.title`),
    section: one(g.id === 'admin' ? `${at}.section` : `pageGuide.section.${g.section}`),
    summary: one(`${at}.summary`),
    items: list('items'),
    tips: list('tips'),
    details: list('details'),
  };
}

describe('resolvePageGuide', () => {
  it('matches static routes exactly', () => {
    expect(resolvePageGuide('/dashboard').id).toBe('overview');
    expect(resolvePageGuide('/dashboard/projects').id).toBe('projects');
    expect(resolvePageGuide('/dashboard/usage').id).toBe('usage');
    expect(resolvePageGuide('/dashboard/account/mcp').id).toBe('mcp');
    expect(resolvePageGuide('/dashboard/feedbacks').id).toBe('feedbacks');
  });

  it('matches dynamic segments', () => {
    expect(resolvePageGuide('/dashboard/projects/abc-123').id).toBe('projectOverview');
    expect(resolvePageGuide('/dashboard/projects/abc-123/tables').id).toBe('projectTables');
    expect(resolvePageGuide('/dashboard/projects/abc-123/sql').id).toBe('projectSql');
    expect(resolvePageGuide('/dashboard/projects/abc-123/functions').id).toBe('projectFunctions');
    expect(resolvePageGuide('/dashboard/projects/abc-123/functions/send-mail').id).toBe('projectFunction');
    expect(resolvePageGuide('/dashboard/account/api-tokens/tok_1/edit').id).toBe('apiTokenEdit');
    expect(resolvePageGuide('/dashboard/changelog/release-5-12-52').id).toBe('changelogEntry');
  });

  it('prefers a literal segment over a dynamic one', () => {
    expect(resolvePageGuide('/dashboard/org/new').id).toBe('orgNew');
    expect(resolvePageGuide('/dashboard/org/acme-42').id).toBe('org');
    expect(resolvePageGuide('/dashboard/account/api-tokens/new').id).toBe('apiTokenEdit');
  });

  it('maps aliases and re-exported pages to one guide', () => {
    expect(resolvePageGuide('/dashboard/projects/p1/backup').id).toBe('projectBackup');
    expect(resolvePageGuide('/dashboard/projects/p1/export').id).toBe('projectBackup');
    expect(resolvePageGuide('/dashboard/org/acme/members').id).toBe('team');
    expect(resolvePageGuide('/dashboard/team').id).toBe('team');
    expect(resolvePageGuide('/dashboard/org/acme/billing').id).toBe('billing');
    expect(resolvePageGuide('/dashboard/profile').id).toBe('account');
  });

  it('ignores a trailing slash, a query and a hash', () => {
    expect(resolvePageGuide('/dashboard/projects/').id).toBe('projects');
    expect(resolvePageGuide('/dashboard/billing?checkout=canceled').id).toBe('billing');
    expect(resolvePageGuide('/dashboard/team#integrations').id).toBe('team');
  });

  it('does not let a dynamic segment swallow slashes or stay empty', () => {
    expect(resolvePageGuide('/dashboard/projects/p1/tables/extra').id).toBe('fallback');
    expect(resolvePageGuide('/dashboard/projects//tables').id).toBe('fallback');
  });

  it('falls back to a generic guide titled like the browser tab', () => {
    const g = resolvePageGuide('/dashboard/projects/p1/something-new');
    expect(g.id).toBe('fallback');
    expect(g.section).toBe('project');
    expect(g.tab).toBeUndefined();
    expect(textOf(g).title).toBe('This page');
    expect(resolvePageGuide('/dashboard/unknown').tab).toBeUndefined();
    expect(fallbackGuide('/dashboard/projects/p1/realtime').tab).toBe('realtime');
    expect(resolvePageGuide('').id).toBe('fallback');
  });
});

describe('PAGE_GUIDES', () => {
  const all = [...PAGE_GUIDES, fallbackGuide('/dashboard/x')];
  const BANNED = [/firebase/i, /firestore/i, /-style\b/i, /alternative to/i];

  it('has unique ids and patterns', () => {
    const ids = PAGE_GUIDES.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    const patterns = PAGE_GUIDES.flatMap((g) => g.patterns);
    expect(new Set(patterns).size).toBe(patterns.length);
  });

  it.each(PAGE_GUIDES.map((g) => [g.id, g] as const))('%s resolves to itself on every pattern', (_id, guide) => {
    expect(guide.patterns.length).toBeGreaterThan(0);
    for (const pattern of guide.patterns) {
      const sample = pattern.replace(/\[[^\]]+\]/g, 'sample-1');
      expect(resolvePageGuide(sample).id).toBe(guide.id);
    }
  });

  it.each(all.map((g) => [g.id, g] as const))('%s has every field filled in', (_id, g) => {
    const { title, section, summary, items, tips, details } = textOf(g);
    for (const s of [title, section, summary, g.icon]) expect(s.trim()).not.toBe('');
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.length).toBeLessThanOrEqual(6);
    expect(tips.length).toBeGreaterThanOrEqual(2);
    expect(tips.length).toBeLessThanOrEqual(4);
    expect(details.length).toBeGreaterThanOrEqual(2);
    expect(details.length).toBeLessThanOrEqual(4);
    for (const s of [...items, ...tips, ...details]) expect(s.trim()).not.toBe('');
  });

  it.each(all.map((g) => [g.id, g] as const))('%s uses no banned words and writes the product name in lower case', (_id, g) => {
    const text = Object.values(textOf(g)).flat().join('\n');
    for (const re of BANNED) expect(text).not.toMatch(re);
    expect(text).not.toMatch(/Basefyio|BASEFYIO(?!_MCP_TOKEN)|base fyio/);
  });

  it('prints code with braces as it is', () => {
    expect(textOf(resolvePageGuide('/dashboard/projects/p1/flows')).tips[1]).toBe('Use {{input.id}} style placeholders to pass input values into actions.');
  });

  it('covers every page of the dashboard sidebar and the project menu', () => {
    const routes = [
      '/dashboard', '/dashboard/projects', '/dashboard/team', '/dashboard/usage', '/dashboard/billing',
      '/dashboard/account', '/dashboard/account/api-tokens', '/dashboard/account/mcp', '/dashboard/feedbacks',
      ...['', '/tables', '/sql', '/database', '/advisors', '/storage', '/auth', '/api-explorer', '/realtime',
        '/connect', '/backup', '/branches', '/integrations', '/flows', '/functions', '/embeddings', '/settings', '/logs',
      ].map((s) => `/dashboard/projects/p1${s}`),
    ];
    for (const r of routes) expect(resolvePageGuide(r).id, r).not.toBe('fallback');
  });
});
