import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import consoleTests from '../messages/en/consoleTests.json';
import { formatDuration, groupBySprint, type TestCaseRow } from './test-lab';

const row = (id: string, sprint: string, status: string) => ({ id, sprint, status }) as TestCaseRow;

describe('groupBySprint', () => {
  it('keeps the order and counts passed and fixed as done', () => {
    const out = groupBySprint([row('A', 'Sprint 1', 'passed'), row('B', 'Sprint 2', 'planned'), row('C', 'Sprint 1', 'fixed'), row('D', 'Sprint 1', 'failed')]);
    expect(out.map((s) => [s.name, s.cases.length, s.done, s.failed])).toEqual([
      ['Sprint 1', 3, 2, 1],
      ['Sprint 2', 1, 0, 0],
    ]);
  });
});

describe('formatDuration', () => {
  it('reads as seconds, then minutes', () => {
    const t = createTranslator({ locale: 'en', messages: { consoleTests }, namespace: 'consoleTests.duration' });
    expect([formatDuration(-5, t), formatDuration(4400, t), formatDuration(92_000, t)]).toEqual(['0s', '4s', '1m 32s']);
  });
});
