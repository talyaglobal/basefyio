import { exposureWarning } from '../../../admin-ui/lib/rls-policies';

/** Stands for the dashboard's translator: the message key and the values put into it. */
const text = (key: string, values?: Record<string, string | number>) => (values ? `${key} ${JSON.stringify(values)}` : key);

/** #251: a table with RLS off says plainly who can read or change it. */
const table = (rlsEnabled: boolean, access?: Partial<Record<'anonRead' | 'anonWrite' | 'authenticatedRead' | 'authenticatedWrite', boolean>>) => ({
  schema: 'public',
  name: 't',
  rlsEnabled,
  rlsForced: false,
  policies: [],
  access: access && { anonRead: false, anonWrite: false, authenticatedRead: false, authenticatedWrite: false, ...access },
});

describe('admin-ui exposureWarning', () => {
  it('warns that the public key reads every row (the default grants)', () => {
    expect(exposureWarning(table(false, { anonRead: true, authenticatedRead: true, authenticatedWrite: true }), text)).toBe(
      'exposure.both {"anon":"read","user":"change"}',
    );
  });

  it('says read and change when the public key can do both', () => {
    expect(exposureWarning(table(false, { anonRead: true, anonWrite: true }), text)).toBe('exposure.anon {"anon":"both"}');
  });

  it('is silent with RLS on, with no grants, or on an older server', () => {
    expect(exposureWarning(table(true, { anonRead: true }), text)).toBeNull();
    expect(exposureWarning(table(false, {}), text)).toBeNull();
    expect(exposureWarning(table(false), text)).toBeNull();
  });
});
