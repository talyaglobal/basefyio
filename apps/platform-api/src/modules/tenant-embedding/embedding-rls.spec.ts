import { embeddingPolicySql, EMBEDDING_POLICY_NAME } from './embedding-rls';

describe('embeddingPolicySql', () => {
  it('adds one idempotent policy per table for the project user and service_role', () => {
    const sql = embeddingPolicySql('kb_user_b4f51abd5e4b007e');
    expect(sql).toContain(`CREATE POLICY ${EMBEDDING_POLICY_NAME} ON public."kb_embeddings"`);
    expect(sql).toContain(`CREATE POLICY ${EMBEDDING_POLICY_NAME} ON public."kb_embeddings_store"`);
    expect(sql.match(/FOR ALL TO "kb_user_b4f51abd5e4b007e", service_role/g)).toHaveLength(2);
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain("to_regclass('public.kb_embeddings')");
  });

  it('never switches row-level security on or off and never grants to anon or authenticated', () => {
    const sql = embeddingPolicySql('proj_user');
    expect(sql).not.toMatch(/ROW LEVEL SECURITY/i);
    expect(sql).not.toMatch(/\banon\b|\bauthenticated\b/);
  });

  it('refuses a role name that is not a plain identifier', () => {
    expect(() => embeddingPolicySql('x"; --')).toThrow();
    expect(() => embeddingPolicySql('')).toThrow();
  });
});
