import { describe, expect, it } from 'vitest';
import { groupFindingsByRule, type AdvisorFinding } from '../advisors';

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
