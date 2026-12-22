import { auditAlertEventId, auditAlertFor, isPlainRead, PlainReadLimiter, plainReadLimitFromEnv } from './audit-policy';

describe('audit alert rules (#188)', () => {
  it('a permanent project deletion is critical, a refused one a warning, plain events raise nothing', () => {
    expect(auditAlertFor('project.deleted.permanent')).toMatchObject({ kind: 'audit.project.deleted.permanent', severity: 'critical' });
    expect(auditAlertFor('project.deleted.permanent.failed')).toMatchObject({ severity: 'warning' });
    expect(auditAlertFor('database_role.dropped')).toMatchObject({ severity: 'warning' });
    expect(auditAlertFor('api_token.rolled')).toBeNull();
    expect(auditAlertFor('data.document.purged')).toBeNull();
    expect(auditAlertFor(null)).toBeNull();
  });
});

describe('auditAlertEventId', () => {
  const t = Date.UTC(2026, 11, 22, 10, 5);
  it('is stable for one resource within an hour, distinct per resource and per hour', () => {
    const a = auditAlertEventId('audit.project.deleted.permanent', 'p1', t);
    expect(auditAlertEventId('audit.project.deleted.permanent', 'p1', t + 30 * 60_000)).toBe(a);
    expect(auditAlertEventId('audit.project.deleted.permanent', 'p2', t)).not.toBe(a);
    expect(auditAlertEventId('audit.project.deleted.permanent', 'p1', t + 2 * 3_600_000)).not.toBe(a);
  });
});

describe('plain GET log policy (#188)', () => {
  it('only a successful, event-less, LOW read is limited', () => {
    expect(isPlainRead('GET', true, { severity: 'LOW', event: null })).toBe(true);
    expect(isPlainRead('get', true, { severity: 'LOW', event: null })).toBe(true);
    expect(isPlainRead('GET', false, { severity: 'MEDIUM', event: null })).toBe(false);
    expect(isPlainRead('POST', true, { severity: 'MEDIUM', event: null })).toBe(false);
    expect(isPlainRead('GET', true, { severity: 'LOW', event: 'x' })).toBe(false);
  });

  it('keeps at most N per actor per minute, resets each minute, and is bounded in actors', () => {
    const l = new PlainReadLimiter(2, 2);
    const t = 60_000 * 10;
    expect([l.allow('a', t), l.allow('a', t), l.allow('a', t), l.allow('b', t)]).toEqual([true, true, false, true]);
    expect(l.allow('c', t)).toBe(false); // actor table is full
    expect(l.allow('a', t + 60_000)).toBe(true); // next minute
    expect(l.dropped).toBe(2);
  });

  it('a limit of 0 turns it off; the env default is 60', () => {
    const l = new PlainReadLimiter(0);
    for (let i = 0; i < 500; i++) expect(l.allow('a')).toBe(true);
    expect(plainReadLimitFromEnv({} as any)).toBe(60);
    expect(plainReadLimitFromEnv({ AUDIT_GET_LOG_PER_MINUTE: '5' } as any)).toBe(5);
    expect(plainReadLimitFromEnv({ AUDIT_GET_LOG_PER_MINUTE: '0' } as any)).toBe(0);
    expect(plainReadLimitFromEnv({ AUDIT_GET_LOG_PER_MINUTE: 'x' } as any)).toBe(60);
  });
});
