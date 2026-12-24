import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import databaseAdvisor from '../../messages/en/databaseAdvisor.json';
import { QUESTIONS, buildRecommendation, type Option } from '../../components/database-advisor';

const t = createTranslator({ locale: 'en', messages: { databaseAdvisor }, namespace: 'databaseAdvisor' });

function pick(labels: Record<string, string>): Record<string, Option> {
  const out: Record<string, Option> = {};
  for (const q of QUESTIONS) {
    const texts: Record<string, string> = databaseAdvisor.questions[q.id].options;
    const opt = q.options.find((o) => texts[o.id] === labels[q.id]);
    if (!opt) throw new Error(`no option "${labels[q.id]}" for ${q.id}`);
    out[q.id] = opt;
  }
  return out;
}

describe('database advisor rationale (feedback #37)', () => {
  it('quotes only the answers that leaned document', () => {
    // AI app + customers + files + search + 10K-1M: documents win through "AI" (2) and "Search" (1).
    const rec = buildRecommendation(
      pick({
        building: 'AI application / knowledge base',
        users: 'My customers / end users',
        structure: 'Large files & documents',
        priority: 'Search across content',
        scale: '10,000 – 1 million',
      }),
      t,
    );
    expect(rec.model).toBe('NOSQL');
    const line = rec.reasoning[0];
    expect(line).toContain('"AI application / knowledge base"');
    expect(line).toContain('"Search across content"');
    expect(line).not.toContain('My customers');
    expect(line).not.toContain('Large files');
    expect(line).not.toContain('10,000');
    expect(line).not.toMatch(/fields (that )?will change/);
  });

  it('keeps the structure sentence when the flexible-fields answer was chosen', () => {
    const rec = buildRecommendation(
      pick({
        building: 'Content management (CMS)',
        users: 'Just me',
        structure: 'Forms with flexible / changing fields',
        priority: 'Collaboration',
        scale: 'Under 10,000 records',
      }),
      t,
    );
    expect(rec.model).toBe('NOSQL');
    expect(rec.reasoning[0]).toContain('"Forms with flexible / changing fields"');
  });
});
