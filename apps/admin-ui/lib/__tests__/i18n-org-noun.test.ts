import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import organizations from '../../messages/en/organizations.json';
import shell from '../../messages/en/shell.json';

/** `{org, select, …}`: one whole sentence per noun, chosen by useOrgNoun().org. */
describe('the Team / Organization noun', () => {
  const t = createTranslator({ locale: 'en', messages: { shell, organizations } });

  it('picks the sentence', () => {
    expect(t('organizations.chooser.title', { org: 'organization' })).toBe('Choose an organization');
    expect(t('organizations.chooser.title', { org: 'team' })).toBe('Choose a team');
    expect(t('shell.header.currentOrg', { org: 'team', name: 'Idea' })).toBe('Team: Idea');
  });

  it('is written in every message that takes it, for both nouns', () => {
    const texts: string[] = [];
    const walk = (node: unknown) => (typeof node === 'string' ? texts.push(node) : Object.values(node as object).forEach(walk));
    walk({ shell, organizations });
    const withNoun = texts.filter((s) => s.includes('{org,'));
    expect(withNoun.length).toBeGreaterThan(10);
    for (const s of withNoun) expect(s).toMatch(/\{org, select, organization \{[\s\S]+\} other \{[\s\S]+\}\}/);
  });
});
