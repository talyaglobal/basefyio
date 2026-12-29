/**
 * Row-level security for the two embedding tables a project gets when pgvector is enabled.
 *
 * The tables are created by the platform admin, so the project's own database user does not own
 * them, and that user is only a NOINHERIT member of `service_role`, so it does not bypass row-level
 * security either. When the project has "row-level security on new tables" switched on (the
 * `bf_rls_on_new_tables` event trigger, on by default for new projects), the tables come up with
 * RLS enabled and no policy: every write from the platform failed with 42501 and every search
 * quietly returned nothing.
 *
 * The policies below give the platform's own access (the project database user and `service_role`)
 * full access and nobody else any. They are inert while RLS is off on the tables, never switch RLS
 * on or off, and never widen what `anon` or `authenticated` can see. Idempotent.
 */
export const EMBEDDING_POLICY_NAME = 'bf_embeddings_platform';

const SAFE_ROLE = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;

/** SQL that adds the platform policy to both embedding tables for the given project database user. */
export function embeddingPolicySql(projectUser: string): string {
  if (!SAFE_ROLE.test(projectUser)) {
    throw new Error('unsafe database role name for the embedding policy');
  }
  const create = (table: string) => `
  IF to_regclass('public.${table}') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = '${table}' AND policyname = '${EMBEDDING_POLICY_NAME}'
     ) THEN
    CREATE POLICY ${EMBEDDING_POLICY_NAME} ON public."${table}"
      FOR ALL TO "${projectUser}", service_role
      USING (true) WITH CHECK (true);
  END IF;`;
  return `DO $bf_embedding_policy$
BEGIN${create('kb_embeddings')}${create('kb_embeddings_store')}
END
$bf_embedding_policy$;`;
}

/** Postgres error code for "new row violates row-level security policy" and "permission denied". */
export function isEmbeddingRlsError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === '42501';
}
