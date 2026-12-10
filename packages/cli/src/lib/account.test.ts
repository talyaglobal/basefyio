import { describe, expect, it } from 'vitest';
import { resolveAccount } from './account.js';

const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const api = (me?: string, profile?: string) => ({
  getMe: async () => ({ email: me }),
  getProfile: async () => ({ email: profile }),
});

describe('resolveAccount', () => {
  it('takes the address in the token', async () => {
    expect(await resolveAccount(token({ email: 'a@example.com' }), api('b@example.com'))).toBe('a@example.com');
  });

  it('skips empty values until it finds an address', async () => {
    expect(await resolveAccount(token({ email: '' }), api('', 'c@example.com'))).toBe('c@example.com');
  });

  it('falls back to the user name when a lookup fails', async () => {
    const broken = { getMe: async () => { throw new Error('503'); }, getProfile: async () => ({}) };
    expect(await resolveAccount(token({ preferred_username: 'dana' }), broken)).toBe('dana');
  });

  it('returns null rather than an empty name', async () => {
    expect(await resolveAccount('not-a-token', api())).toBeNull();
  });
});
