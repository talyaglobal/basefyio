import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import rlsPolicies from '../../messages/en/rlsPolicies.json';
import { rlsOffBanner, type RlsPolicyTable } from '../rls-policies';

const text = createTranslator({ locale: 'en', namespace: 'rlsPolicies', messages: { rlsPolicies } });

const base: RlsPolicyTable = {
  schema: 'public',
  name: 'orders',
  rlsEnabled: false,
  rlsForced: false,
  access: { anonRead: true, anonWrite: false, authenticatedRead: true, authenticatedWrite: false },
  policies: [],
};

describe('rlsOffBanner (#32)', () => {
  it('warns that the public key can read every row when RLS is off', () => {
    const b = rlsOffBanner(base, text);
    expect(b?.title).toContain('"orders"');
    expect(b?.detail).toBe('Row-level security is off: anyone with your public (anon) key can read every row.');
    expect(b?.confirm).toContain('see no rows');
  });

  it('says existing policies start applying when there are some', () => {
    const b = rlsOffBanner({ ...base, policies: [{ name: 'p', command: 'SELECT', permissive: true, roles: ['anon'], using: 'true', withCheck: null } as never] }, text);
    expect(b?.confirm).toContain('1 existing policy starts applying');
  });

  it('is null when RLS is on or the grants expose nothing', () => {
    expect(rlsOffBanner({ ...base, rlsEnabled: true }, text)).toBeNull();
    expect(rlsOffBanner({ ...base, access: { anonRead: false, anonWrite: false, authenticatedRead: false, authenticatedWrite: false } }, text)).toBeNull();
    expect(rlsOffBanner({ ...base, access: undefined }, text)).toBeNull();
  });
});
