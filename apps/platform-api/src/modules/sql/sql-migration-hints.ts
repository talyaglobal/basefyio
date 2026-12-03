/**
 * What to do instead, for the statements and errors a migration written for
 * another Postgres host runs into in the SQL editor (#295).
 *
 * Pure functions. They only add words to a refusal or an error; they never
 * change what the guard refuses or what Postgres accepts.
 */

/** A next step for a statement the guard refuses for every caller, or null. */
export function forbiddenOperationHint(pattern: string): string | null {
  switch (pattern) {
    case 'CREATE EXTENSION':
      return 'Turn extensions on from Database → Extensions (or PUT /api/projects/:projectId/database/extensions), then remove the CREATE EXTENSION line from the script.';
    case 'GRANT':
    case 'REVOKE':
    case 'ALTER DEFAULT PRIVILEGES':
      return 'New tables are granted to anon and authenticated by Settings → Data access ("Grant API access to new tables automatically"); service_role always gets them. To run your own GRANT, REVOKE or ALTER DEFAULT PRIVILEGES, apply the migration over the direct database connection (the Connection panel of the project), where it runs as the project owner and Postgres permissions apply.';
    case 'SET ROLE':
      return 'Use SET LOCAL ROLE service_role; as the first statement of the same run instead. It lasts until the run ends and bypasses row-level security, so it can seed tables with FORCE ROW LEVEL SECURITY.';
    case 'COPY':
      return 'Load CSV or JSON rows with the Table Editor import, or run COPY from psql (\\copy) over the direct database connection.';
    default:
      return null;
  }
}

/**
 * A next step for a Postgres error that a migration written for a host whose
 * auth.uid() returns uuid, or which keeps users in an auth.users table, hits
 * here. Null when the error is anything else.
 */
export function migrationErrorHint(err: { code?: string; message?: string }): string | null {
  const message = String(err?.message ?? '');
  // operator does not exist: uuid = text (or text = uuid)
  if (err?.code === '42883' && /\buuid\s*=\s*text\b|\btext\s*=\s*uuid\b/i.test(message)) {
    return 'auth.uid() returns text in this project. Switch it to uuid under Database → Policies ("Switch to uuid") while nothing uses it yet, or compare with user_id::text = auth.uid().';
  }
  // column "x" is of type uuid but default expression is of type text
  if (err?.code === '42804' && /type uuid but default expression is of type text/i.test(message)) {
    return 'auth.uid() returns text in this project. Switch it to uuid under Database → Policies ("Switch to uuid"), or write DEFAULT (auth.uid())::uuid.';
  }
  // relation "auth.users" does not exist / referenced relation "users" is not a table
  if (err?.code === '42P01' && /"auth\.users"/i.test(message)) {
    return "This project's users live in its auth service, not in an auth.users table. Drop the REFERENCES auth.users(id) clause and keep the column as uuid NOT NULL DEFAULT auth.uid(); see the import checklist in the security docs.";
  }
  return null;
}
