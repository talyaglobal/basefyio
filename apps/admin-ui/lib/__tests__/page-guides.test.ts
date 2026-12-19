import { describe, expect, it } from 'vitest';
import { PAGE_GUIDES, fallbackGuide, resolvePageGuide } from '../page-guides';

describe('resolvePageGuide', () => {
  it('matches static routes exactly', () => {
    expect(resolvePageGuide('/dashboard').id).toBe('overview');
    expect(resolvePageGuide('/dashboard/projects').id).toBe('projects');
    expect(resolvePageGuide('/dashboard/usage').id).toBe('usage');
    expect(resolvePageGuide('/dashboard/account/mcp').id).toBe('mcp');
    expect(resolvePageGuide('/dashboard/feedbacks').id).toBe('feedbacks');
  });

  it('matches dynamic segments', () => {
    expect(resolvePageGuide('/dashboard/projects/abc-123').id).toBe('project-overview');
    expect(resolvePageGuide('/dashboard/projects/abc-123/tables').id).toBe('project-tables');
    expect(resolvePageGuide('/dashboard/projects/abc-123/sql').id).toBe('project-sql');
    expect(resolvePageGuide('/dashboard/projects/abc-123/functions').id).toBe('project-functions');
    expect(resolvePageGuide('/dashboard/projects/abc-123/functions/send-mail').id).toBe('project-function');
    expect(resolvePageGuide('/dashboard/account/api-tokens/tok_1/edit').id).toBe('api-token-edit');
    expect(resolvePageGuide('/dashboard/changelog/release-5-12-52').id).toBe('changelog-entry');
  });

  it('prefers a literal segment over a dynamic one', () => {
    expect(resolvePageGuide('/dashboard/org/new').id).toBe('org-new');
    expect(resolvePageGuide('/dashboard/org/acme-42').id).toBe('org');
    expect(resolvePageGuide('/dashboard/account/api-tokens/new').id).toBe('api-token-edit');
  });

  it('maps aliases and re-exported pages to one guide', () => {
    expect(resolvePageGuide('/dashboard/projects/p1/backup').id).toBe('project-backup');
    expect(resolvePageGuide('/dashboard/projects/p1/export').id).toBe('project-backup');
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
    expect(g.section).toBe('Project');
    expect(g.title).toBe('This page');
    expect(resolvePageGuide('/dashboard/unknown').title).toBe('This page');
    expect(fallbackGuide('/dashboard/projects/p1/realtime').title).toBe('Realtime');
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
    for (const s of [g.title, g.section, g.summary, g.icon]) expect(s.trim()).not.toBe('');
    expect(g.items.length).toBeGreaterThanOrEqual(3);
    expect(g.items.length).toBeLessThanOrEqual(6);
    expect(g.tips.length).toBeGreaterThanOrEqual(2);
    expect(g.tips.length).toBeLessThanOrEqual(4);
    expect(g.details.length).toBeGreaterThanOrEqual(2);
    expect(g.details.length).toBeLessThanOrEqual(4);
    for (const s of [...g.items, ...g.tips, ...g.details]) expect(s.trim()).not.toBe('');
  });

  it.each(all.map((g) => [g.id, g] as const))('%s uses no banned words and writes the product name in lower case', (_id, g) => {
    const text = [g.title, g.section, g.summary, ...g.items, ...g.tips, ...g.details].join('\n');
    for (const re of BANNED) expect(text).not.toMatch(re);
    expect(text).not.toMatch(/Basefyio|BASEFYIO(?!_MCP_TOKEN)|base fyio/);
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
