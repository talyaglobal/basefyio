import { describe, expect, it } from 'vitest';
import { canApplyFix, groupFindingsByRule, type AdvisorFinding } from '../advisors';

const f = (ruleId: string, n: number): AdvisorFinding => ({
  id: `${ruleId}:${n}`,
  ruleId,
  severity: 'warn',
  category: 'performance',
  title: ruleId,
  detail: '',
  entity: `public.t${n}`,
  fixSql: '',
  docsHint: '',
});

describe('groupFindingsByRule', () => {
  it('groups by rule and flags a rule cut off at the row limit', () => {
    const findings = [...Array.from({ length: 200 }, (_, i) => f('fk', i)), f('other', 1)];
    const groups = groupFindingsByRule(findings);
    expect(groups.map((g) => [g.ruleId, g.findings.length, g.capped])).toEqual([
      ['fk', 200, true],
      ['other', 1, false],
    ]);
  });
});

describe('canApplyFix (#296)', () => {
  it('allows the single ALTER VIEW … SET (security_invoker = true) of the view rule', () => {
    expect(canApplyFix({ ruleId: 'security_definer_view', fixSql: 'ALTER VIEW public.open_todos SET (security_invoker = true);' })).toBe(true);
    expect(canApplyFix({ ruleId: 'security_definer_view', fixSql: 'ALTER VIEW app."My View" SET (security_invoker = true);' })).toBe(true);
  });

  it('refuses other rules, extra statements and the pre-15 fallback', () => {
    expect(canApplyFix({ ruleId: 'rls_disabled', fixSql: 'ALTER VIEW v SET (security_invoker = true);' })).toBe(false);
    expect(canApplyFix({ ruleId: 'security_definer_view', fixSql: 'ALTER VIEW v SET (security_invoker = true); DROP TABLE t;' })).toBe(false);
    expect(canApplyFix({ ruleId: 'security_definer_view', fixSql: '-- old server\nREVOKE SELECT ON public.v FROM anon, authenticated;' })).toBe(false);
  });
});
