import { describe, expect, it } from 'vitest';
import {
  HANDOFF_MAX_STATEMENTS,
  canHandOffPlan,
  planRequestFor,
  planSqlStatements,
  prepareHandoff as prepare,
  type HandoffTurn,
} from '../ai-plan-handoff';
import { createTranslator } from 'next-intl';
import assistant from '../../messages/en/assistant.json';

const t = createTranslator({ locale: 'en', messages: { assistant }, namespace: 'assistant.handoff' });
const prepareHandoff = (turns: HandoffTurn[], planIndex: number) => prepare(turns, planIndex, t);

const plan = [
  '1. Create the table',
  '```sql',
  'CREATE TABLE notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid());',
  '```',
  '2. Check it',
  '```sql',
  'SELECT count(*) FROM notes;',
  '```',
  '### Next steps',
  '```ts',
  'console.log(1)',
  '```',
].join('\n');

describe('Plan → Agent handoff (#161 stage 4)', () => {
  it('takes the plan’s SQL blocks in order and nothing else', () => {
    expect(planSqlStatements(plan)).toEqual([
      'CREATE TABLE notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid());',
      'SELECT count(*) FROM notes;',
    ]);
  });

  it('ignores an unclosed fence (a cut-off reply)', () => {
    expect(planSqlStatements('```sql\nSELECT 1;\n```\n```sql\nDROP TABLE x')).toEqual(['SELECT 1;']);
  });

  it('only offers a settled plan reply', () => {
    expect(canHandOffPlan({ role: 'assistant', mode: 'plan', content: plan })).toBe(true);
    expect(canHandOffPlan({ role: 'assistant', mode: 'plan', content: plan, streaming: true })).toBe(false);
    expect(canHandOffPlan({ role: 'assistant', mode: 'ask', content: plan })).toBe(false);
    expect(canHandOffPlan({ role: 'assistant', mode: 'agent', content: plan })).toBe(false);
    expect(canHandOffPlan({ role: 'user', mode: 'plan', content: plan })).toBe(false);
    expect(canHandOffPlan({ role: 'assistant', mode: 'plan', content: '   ' })).toBe(false);
    expect(canHandOffPlan(undefined)).toBe(false);
  });

  it('finds the request the plan answered', () => {
    const turns: HandoffTurn[] = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'a' },
      { role: 'user', content: 'plan a notes table' },
      { role: 'assistant', mode: 'plan', content: plan },
    ];
    expect(planRequestFor(turns, 3)).toBe('plan a notes table');
    expect(planRequestFor(turns, 0)).toBe('');
  });

  it('prepares a handoff with the plan’s SQL', () => {
    const turns: HandoffTurn[] = [
      { role: 'user', content: 'plan a notes table' },
      { role: 'assistant', mode: 'plan', content: plan },
    ];
    const r = prepareHandoff(turns, 1);
    expect(r).toEqual({
      ok: true,
      sql: planSqlStatements(plan),
      request: 'plan a notes table',
      text: 'Run the plan above in Agent mode (2 SQL blocks).',
    });
  });

  it('hands a plan without SQL over as a request', () => {
    const r = prepareHandoff([{ role: 'assistant', mode: 'plan', content: '1. Think\n2. Decide' }], 0);
    expect(r).toEqual({ ok: true, sql: [], request: 'Carry out the plan above.', text: 'Carry out the plan above in Agent mode.' });
  });

  it('refuses a plan with more SQL blocks than an agent turn keeps, and a non-plan turn', () => {
    const many = Array.from({ length: HANDOFF_MAX_STATEMENTS + 1 }, (_, i) => `\`\`\`sql\nSELECT ${i};\n\`\`\``).join('\n');
    const r = prepareHandoff([{ role: 'assistant', mode: 'plan', content: many }], 0);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/11 SQL blocks/);
    expect(prepareHandoff([{ role: 'assistant', mode: 'ask', content: plan }], 0).ok).toBe(false);
    expect(prepareHandoff([], -1).ok).toBe(false);
  });
});
