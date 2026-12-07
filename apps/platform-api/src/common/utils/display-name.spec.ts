import { getDisplayName, looksLikeEmail, nameFromOAuthClaims } from './display-name';

describe('display names (#341)', () => {
  it('uses the full name, else the local part of the current email', () => {
    expect(getDisplayName({ firstName: 'Ada', lastName: 'Lovelace', email: 'a@example.com' })).toBe('Ada Lovelace');
    expect(getDisplayName({ email: 'grace@example.com' })).toBe('grace');
  });

  it('skips a name part that holds an email address', () => {
    expect(looksLikeEmail('old@gmail.example')).toBe(true);
    expect(looksLikeEmail('Omer')).toBe(false);
    expect(getDisplayName({ firstName: 'old@gmail.example', email: 'new@example.com' })).toBe('new');
  });

  it('reads OAuth claims, dropping any that is an email address', () => {
    expect(nameFromOAuthClaims('Omer Faruk', 'Karagol')).toEqual({ firstName: 'Omer Faruk', lastName: 'Karagol' });
    expect(nameFromOAuthClaims(undefined, undefined, 'Ada King Lovelace')).toEqual({ firstName: 'Ada', lastName: 'King Lovelace' });
    expect(nameFromOAuthClaims(undefined, undefined, 'someone@gmail.example')).toEqual({ firstName: null, lastName: null });
    expect(nameFromOAuthClaims('someone@gmail.example', 'Karagol')).toEqual({ firstName: null, lastName: 'Karagol' });
    expect(nameFromOAuthClaims('  ', undefined, undefined)).toEqual({ firstName: null, lastName: null });
  });
});
