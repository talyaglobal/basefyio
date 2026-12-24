import { missingGrantWarning } from '../../../admin-ui/lib/rls-policies';

/** Stands for the dashboard's translator: the message key and the values put into it. */
const text = (key: string, values?: Record<string, string | number>) => (values ? `${key} ${JSON.stringify(values)}` : key);

/** #393: a policy for a role without the table privilege says so. */
const table = (access?: Partial<Record<'anonRead' | 'anonWrite' | 'authenticatedRead' | 'authenticatedWrite', boolean>>) => ({
  schema: 'public',
  name: 'qa_rls',
  rlsEnabled: true,
  rlsForced: false,
  policies: [],
  access: access && { anonRead: false, anonWrite: false, authenticatedRead: false, authenticatedWrite: false, ...access },
});

describe('admin-ui missingGrantWarning', () => {
  it('names the role and gives the GRANT when anon cannot read', () => {
    const warning = missingGrantWarning(table({}), 'SELECT', ['anon'], text);
    expect(warning?.message).toBe('grant.one {"role":"anon","privileges":"SELECT"}');
    expect(warning?.sql).toBe('GRANT SELECT ON "public"."qa_rls" TO anon;');
  });

  it('asks only for what is missing on an ALL policy', () => {
    expect(missingGrantWarning(table({ authenticatedRead: true }), 'ALL', ['authenticated'], text)?.sql).toBe(
      'GRANT INSERT, UPDATE, DELETE ON "public"."qa_rls" TO authenticated;',
    );
  });

  it('is silent with the privilege, for other roles, or on an older server', () => {
    expect(missingGrantWarning(table({ anonRead: true }), 'SELECT', ['anon'], text)).toBeNull();
    expect(missingGrantWarning(table({ anonWrite: true }), 'INSERT', ['anon'], text)).toBeNull();
    expect(missingGrantWarning(table({}), 'SELECT', ['service_role', 'public'], text)).toBeNull();
    expect(missingGrantWarning(table(), 'SELECT', ['anon'], text)).toBeNull();
  });
});
