import { describe, expect, it } from 'vitest';
import { alertMessage, badgeCount, highestSeverity, severityBadgeClass, shouldPoll, ROOT_ALERTS_POLL_MS } from './root-alerts';
import { humanizeMessage } from './format';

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

const U1 = '5b0c8a3e-1111-4000-8000-000000000001';
const U2 = '9f8e7d6c-2222-4000-8000-000000000002';

describe('alertMessage', () => {
  it('drops the empty parentheses an older renderer left behind', () => {
    expect(alertMessage('auth user deactivated — by X (mail) () on Y (mail) ()')).toBe(
      'auth user deactivated — by X (mail) on Y (mail)',
    );
  });

  it('drops a dangling "on <type>:" with no id after it', () => {
    expect(alertMessage('auth role updated to root on user:')).toBe('auth role updated to root');
    expect(alertMessage('AUTH_ROLE_UPDATED_TO_ROOT on user:-')).toBe('auth role updated to root');
    expect(alertMessage('BILLING_PLAN_DELETED on plan: , by X')).toBe('billing plan deleted, by X');
  });

  it('removes the id after a named actor or target', () => {
    expect(alertMessage(`AUTH_USER_DEACTIVATED — by X (mail) (${U1}) on user Y (mail) (${U2})`)).toBe(
      'auth user deactivated — by X (mail) on user Y (mail)',
    );
  });

  it('falls back to a short id when there is no name', () => {
    expect(alertMessage(`AUTH_ROLE_UPDATED_TO_ROOT on user:${U2}`)).toBe('auth role updated to root on user 9f8e7d6c');
    expect(alertMessage(`AUTH_ROLE_UPDATED_TO_ROOT — by Unknown user (${U1}) on user:${U2}`)).toBe(
      'auth role updated to root — by user 5b0c8a3e on user 9f8e7d6c',
    );
  });

  it('leaves ordinary text and parentheses with content alone', () => {
    expect(alertMessage('Backup of project Shop (eu-1) failed: disk full')).toBe('Backup of project Shop (eu-1) failed: disk full');
    expect(alertMessage('')).toBe('');
    expect(alertMessage(null)).toBe('');
  });
});

describe('humanizeMessage', () => {
  it('removes a parenthesised id whole, not only the id inside the brackets', () => {
    expect(humanizeMessage(`by X (mail) (${U1}) acted`)).toBe('by X (mail) acted');
  });

  it('keeps the letter s before an id (the old pattern ate it)', () => {
    expect(humanizeMessage(`3 tries (${U1})`)).toBe('3 tries');
  });
});
