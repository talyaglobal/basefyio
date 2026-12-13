import { describe, expect, it } from 'vitest';
import { sectionTitle } from './section-title';

describe('sectionTitle', () => {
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
