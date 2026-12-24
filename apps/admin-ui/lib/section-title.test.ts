import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import shell from '../messages/en/shell.json';
import { sectionOf, tabTitle as title } from './section-title';

const t = createTranslator({ locale: 'en', messages: { shell }, namespace: 'shell.tab' });
const tabTitle = (path: string, names: Parameters<typeof title>[1]) => title(path, names, t);
/** The title without a project or an organization name. */
const sectionTitle = (path: string) => tabTitle(path, {})?.replace(' | basefyio', '') ?? null;

describe('sectionOf', () => {
  it('knows which pages are tools of a project', () => {
    expect(sectionOf('/dashboard/projects/1/sql')).toEqual({ key: 'sqlEditor', inProject: true });
    expect(sectionOf('/dashboard/projects/1')).toEqual({ key: 'projectOverview', inProject: false });
  });

  it('names each organization tab', () => {
    expect(sectionTitle('/dashboard/org/abc123')).toBe('Organization');
    expect(sectionTitle('/dashboard/org/abc123/members')).toBe('Members');
    expect(sectionTitle('/dashboard/org/abc123/projects')).toBe('Projects');
    expect(sectionTitle('/dashboard/org/abc123/billing')).toBe('Billing');
    expect(sectionTitle('/dashboard/org/abc123/settings')).toBe('Settings');
    expect(sectionTitle('/dashboard/org/new')).toBe('New organization');
  });

  it('keeps the other sections and leaves changelog entries alone', () => {
    expect(sectionTitle('/dashboard')).toBe('Overview');
    expect(sectionTitle('/dashboard/projects/1/sql')).toBe('SQL editor · Project');
    expect(sectionTitle('/dashboard/projects/1/data')).toBe('Data · Project');
    expect(sectionTitle('/dashboard/projects/1')).toBe('Project overview');
    expect(sectionTitle('/dashboard/projects')).toBe('Projects');
    expect(sectionTitle('/dashboard/changelog/release-5-0-0')).toBeNull();
  });
});

describe('tabTitle', () => {
  it('adds the organization name to organization tabs (#87)', () => {
    expect(tabTitle('/dashboard/org/abc123/members', { orgName: 'Idea' })).toBe('Members · Idea | basefyio');
    expect(tabTitle('/dashboard/org/abc123', { orgName: 'Idea' })).toBe('Organization · Idea | basefyio');
    expect(tabTitle('/dashboard/org/abc123/billing', {})).toBe('Billing | basefyio');
    expect(tabTitle('/dashboard/org/new', { orgName: 'Idea' })).toBe('New organization | basefyio');
  });

  it('keeps project and section titles', () => {
    expect(tabTitle('/dashboard/projects/1/tables', { projectName: 'Shop' })).toBe('Tables · Shop | basefyio');
    expect(tabTitle('/dashboard/projects/1', { projectName: 'Shop' })).toBe('Overview · Shop | basefyio');
    expect(tabTitle('/dashboard/billing', { orgName: 'Idea' })).toBe('Billing | basefyio');
    expect(tabTitle('/dashboard/changelog/release-5-0-0', {})).toBeNull();
  });
});
