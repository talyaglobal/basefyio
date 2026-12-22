import { describe, expect, it } from 'vitest';
import { alertBarHeadline, alertBarSeverity } from '../console-alert-tone';

const cond = (severity: 'critical' | 'warning', key = 'c') => ({ key, severity, title: key, detail: '' });
const alert = (severity: 'critical' | 'warning', id = 'a') =>
  ({ id, source: 'platform-api', kind: 'k', severity, title: id, detail: null, metadata: null, occurredAt: '' });

describe('console alert bar tone', () => {
  it('is warning when nothing is critical, critical when anything is', () => {
    expect(alertBarSeverity({ conditions: [], alerts: [alert('warning')] })).toBe('warning');
    expect(alertBarSeverity({ conditions: [cond('warning')], alerts: [alert('warning')] })).toBe('warning');
    expect(alertBarSeverity({ conditions: [], alerts: [alert('warning'), alert('critical')] })).toBe('critical');
    expect(alertBarSeverity({ conditions: [cond('critical')], alerts: [] })).toBe('critical');
  });

  it('headlines a critical item over an earlier warning', () => {
    const h = alertBarHeadline([cond('warning', 'w')], [alert('critical', 'x')]);
    expect(h).toMatchObject({ kind: 'alert', item: { id: 'x' } });
    expect(alertBarHeadline([cond('critical', 'd')], [alert('critical', 'x')])).toMatchObject({ kind: 'condition' });
    expect(alertBarHeadline([], [alert('warning', 'y')])).toMatchObject({ item: { id: 'y' } });
    expect(alertBarHeadline([], [])).toBeNull();
  });
});
