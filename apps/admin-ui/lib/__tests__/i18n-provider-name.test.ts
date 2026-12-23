import { describe, expect, it } from 'vitest';
import { providerName } from '@/lib/i18n/provider-name';

describe('providerName', () => {
  it('gives the brand name whatever the case of the id, and an unknown id as it came', () => {
    expect(['google', 'github', 'GITHUB', 'gitlab'].map(providerName)).toEqual(['Google', 'GitHub', 'GitHub', 'gitlab']);
  });
});
