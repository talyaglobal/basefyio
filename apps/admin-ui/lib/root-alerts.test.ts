import { describe, expect, it } from 'vitest';
import { badgeCount, highestSeverity, severityBadgeClass, shouldPoll, ROOT_ALERTS_POLL_MS } from './root-alerts';

describe('highestSeverity', () => {
  it('picks the most serious severity that has open alerts', () => {
    expect(highestSeverity({ LOW: 3, HIGH: 1, MEDIUM: 2 })).toBe('HIGH');
    expect(highestSeverity({ CRITICAL: 1, LOW: 9 })).toBe('CRITICAL');
    expect(highestSeverity({ medium: 1 })).toBe('MEDIUM');
  });

  it('ignores zero counts and is null when nothing is open', () => {
    expect(highestSeverity({ CRITICAL: 0, LOW: 1 })).toBe('LOW');
    expect(highestSeverity({})).toBeNull();
    expect(highestSeverity(undefined)).toBeNull();
  });

  it('ranks an unknown severity below LOW but still reports it', () => {
    expect(highestSeverity({ INFO: 2 })).toBe('INFO');
    expect(highestSeverity({ INFO: 2, LOW: 1 })).toBe('LOW');
  });
});

describe('badgeCount', () => {
  it('caps the label at 99+ and hides zero', () => {
    expect(badgeCount(0)).toBeNull();
    expect(badgeCount(-1)).toBeNull();
    expect(badgeCount(7)).toBe('7');
    expect(badgeCount(99)).toBe('99');
    expect(badgeCount(100)).toBe('99+');
  });
});

describe('severityBadgeClass', () => {
  it('uses danger for critical, warning for high and medium, muted otherwise', () => {
    expect(severityBadgeClass('CRITICAL')).toContain('bg-danger');
    expect(severityBadgeClass('high')).toContain('bg-warning');
    expect(severityBadgeClass('MEDIUM')).toContain('bg-warning');
    expect(severityBadgeClass('LOW')).toContain('bg-muted');
    expect(severityBadgeClass(null)).toContain('bg-muted');
  });
});

describe('shouldPoll', () => {
  const now = 1_000_000;

  it('never polls while the tab is hidden', () => {
    expect(shouldPoll({ visibility: 'hidden', lastFetchedAt: 0, now })).toBe(false);
    expect(shouldPoll({ visibility: 'hidden', lastFetchedAt: null, now })).toBe(false);
  });

  it('polls a visible tab once the interval has passed', () => {
    expect(shouldPoll({ visibility: 'visible', lastFetchedAt: null, now })).toBe(true);
    expect(shouldPoll({ visibility: 'visible', lastFetchedAt: now - ROOT_ALERTS_POLL_MS, now })).toBe(true);
    expect(shouldPoll({ visibility: 'visible', lastFetchedAt: now - ROOT_ALERTS_POLL_MS + 1, now })).toBe(false);
  });

  it('catches up at once when a tab that missed a poll becomes visible again', () => {
    expect(shouldPoll({ visibility: 'visible', lastFetchedAt: now - 5 * ROOT_ALERTS_POLL_MS, now })).toBe(true);
  });

  it('honours a custom interval', () => {
    expect(shouldPoll({ visibility: 'visible', lastFetchedAt: now - 10, now, intervalMs: 10 })).toBe(true);
    expect(shouldPoll({ visibility: 'visible', lastFetchedAt: now - 9, now, intervalMs: 10 })).toBe(false);
  });
});
