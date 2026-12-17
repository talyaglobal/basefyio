import { describe, expect, it } from 'vitest';
import {
  applicationsEmptyHint,
  applicationStatusLabel,
  applicationStatusTone,
  buildApplicationsQuery,
  formatFileSize,
  dateInputToIso,
  isoToDateInput,
  safeHttpUrl,
  isRetentionDue,
  isValidSlug,
  missingFieldsFromDetails,
  publishHint,
  missingForPublish,
  postingStatusTone,
  retentionDaysLeft,
  retentionLabel,
  slugFromTitle,
  totalCount,
} from './careers-utils';

const NOW = new Date('2026-12-15T12:00:00Z').getTime();

describe('careers labels and tones', () => {
  it('labels and tones statuses', () => {
    expect(applicationStatusLabel('INTERVIEW')).toBe('Interview');
    expect(applicationStatusTone('HIRED')).toBe('success');
    expect(applicationStatusTone('REJECTED')).toBe('danger');
    expect(postingStatusTone('PUBLISHED')).toBe('success');
    expect(postingStatusTone('DRAFT')).toBe('neutral');
  });
});

describe('retention', () => {
  it('computes days left and due state', () => {
    expect(retentionDaysLeft('2027-01-14T12:00:00Z', NOW)).toBe(30);
    expect(isRetentionDue('2026-12-15T11:59:00Z', NOW)).toBe(true);
    expect(isRetentionDue('2026-12-16T00:00:00Z', NOW)).toBe(false);
    expect(retentionLabel('2026-12-10T00:00:00Z', NOW)).toBe('Due now');
    expect(retentionLabel('2026-12-16T00:00:00Z', NOW)).toBe('In 1 day');
    expect(retentionLabel('2027-01-14T12:00:00Z', NOW)).toBe('In 30 days');
  });
  it('treats an invalid date as not due', () => {
    expect(isRetentionDue('nope', NOW)).toBe(false);
  });
});

describe('slug', () => {
  it('builds a slug from a title', () => {
    expect(slugFromTitle('Backend Engineer')).toBe('backend-engineer');
    expect(slugFromTitle('  Developer Advocate (EU) & Docs!  ')).toBe('developer-advocate-eu-and-docs');
    expect(slugFromTitle('Caf\u00e9 \u00dcn\u00efcode')).toBe('cafe-unicode');
    expect(slugFromTitle('---')).toBe('');
  });
  it('caps the length at 120 without a trailing hyphen', () => {
    const s = slugFromTitle(`${'a'.repeat(119)} bbb`);
    expect(s.length).toBeLessThanOrEqual(120);
    expect(s.endsWith('-')).toBe(false);
  });
  it('validates slugs', () => {
    expect(isValidSlug('backend-engineer')).toBe(true);
    expect(isValidSlug('Backend')).toBe(false);
    expect(isValidSlug('a--b')).toBe(false);
    expect(isValidSlug('')).toBe(false);
  });
});

describe('query string', () => {
  it('leaves empty values out', () => {
    expect(buildApplicationsQuery({})).toBe('');
    expect(buildApplicationsQuery({ status: '', q: '  ' })).toBe('');
  });
  it('encodes the filters', () => {
    expect(buildApplicationsQuery({ status: 'NEW', postingId: 'p1', q: 'ada l', cursor: 'c1', limit: 25 })).toBe(
      '?status=NEW&postingId=p1&q=ada+l&cursor=c1&limit=25',
    );
  });
});

describe('counts and sizes', () => {
  it('totals the counts', () => {
    expect(totalCount({ NEW: 2, REVIEWING: 3 })).toBe(5);
    expect(totalCount({ NEW: 2, total: 9 })).toBe(9);
  });
  it('formats file sizes', () => {
    expect(formatFileSize(null)).toBe('');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(250 * 1024)).toBe('250 KB');
    expect(formatFileSize(3.5 * 1024 * 1024)).toBe('3.5 MB');
  });
});

describe('publish validation', () => {
  it('reads missing fields from several shapes', () => {
    expect(Object.keys(missingFieldsFromDetails({ missing: ['title', 'about'] }))).toEqual(['title', 'about']);
    expect(missingFieldsFromDetails(['title'])).toEqual({});
    expect(missingFieldsFromDetails(undefined)).toEqual({});
  });
  it('finds what is missing locally', () => {
    const base = {
      title: 'T', summary: 'S', team: 'Eng', location: null, workMode: null,
      about: 'a', responsibilities: 'r', requirements: 'q',
    };
    expect(Object.keys(missingForPublish(base))).toEqual(['location']);
    expect(missingForPublish({ ...base, workMode: 'REMOTE' })).toEqual({});
    expect(Object.keys(missingForPublish({ ...base, location: 'Berlin', about: ' ' }))).toEqual(['about']);
  });
});

describe('dates and links', () => {
  it('converts date input values', () => {
    expect(isoToDateInput('2027-02-01T23:59:59.000Z')).toBe('2027-02-01');
    expect(isoToDateInput(null)).toBe('');
    expect(dateInputToIso('2027-02-01')).toBe('2027-02-01T23:59:59.000Z');
    expect(dateInputToIso('')).toBeNull();
    expect(dateInputToIso('2027-13-40')).toBeNull();
  });
  it('allows only http(s) links', () => {
    expect(safeHttpUrl('https://github.com/ada')).toBe('https://github.com/ada');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('not a url')).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});

describe('publish hint', () => {
  it('words the missing fields', () => {
    expect(publishHint(undefined)).toBe('');
    expect(publishHint([])).toBe('');
    expect(publishHint(['location'])).toBe('Add a location before publishing.');
    expect(publishHint(['location', 'about', 'requirements'])).toBe('Add a location, an about text and the requirements before publishing.');
  });
});

describe('applicationsEmptyHint', () => {
  it('says to publish a posting when none is published, whatever the switch', () => {
    expect(applicationsEmptyHint({ accepting: true, publishedPostings: 0 })).toMatch(/No posting is published/);
    expect(applicationsEmptyHint({ accepting: false, publishedPostings: 0 })).toMatch(/Publish a posting, then turn on/);
  });

  it('only asks to turn the switch on when a posting is already published', () => {
    const hint = applicationsEmptyHint({ accepting: false, publishedPostings: 2 });
    expect(hint).toMatch(/switched off/);
    expect(hint).not.toMatch(/Publish a posting/);
  });

  it('is the plain waiting message when applying is possible', () => {
    expect(applicationsEmptyHint({ accepting: true, publishedPostings: 1 })).toMatch(/appear here as soon as someone applies/);
  });
});
