import type { DataGridColumn } from "@/ui/data-grid";

/*
 * The sample content of the home page's product windows. Every call, path and statement is copied
 * from verified sources: the basefyio-js README (packages/sdk/README.md), the REST API reference
 * (/docs/api) and the row level security examples in content/docs/security.mdx. The rows are
 * obviously sample data: a todos table with made-up titles and ids cut short.
 */

/** The minimal use of basefyio-js, as its README gives it. */
export const JS_EXAMPLE = `import { createClient } from 'basefyio-js';

const basefyio = createClient({
  projectId: 'YOUR_PROJECT_ID',
  apiKey: 'YOUR_ANON_KEY',
});

const { data, error } = await basefyio
  .from('todos')
  .select('*')
  .eq('done', false);`;

/** The same read over the REST API. */
export function curlExample(apiUrl: string): string {
  return `curl -G \\
  "${apiUrl}/api/rest/v1/todos" \\
  -d "select=*" -d "done=eq.false" \\
  -H "apikey: YOUR_ANON_KEY"`;
}

/** The request line the two clients above send. */
export const REST_REQUEST_LINE = "GET /api/rest/v1/todos?select=*&done=eq.false";

/** The query of the SQL editor tab: the same open todos, newest first. */
export const SQL_QUERY = `-- Open todos, newest first
select id, title, created_at
from todos
where done = false
order by created_at desc;`;

/** Row level security on the todos table, in the shape of the docs' examples (security.mdx). */
export const RLS_POLICY = `ALTER TABLE todos ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own todos" ON todos
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());`;

export const TODO_COLUMNS: DataGridColumn[] = [
  { name: "id", type: "uuid", mono: true },
  { name: "title", type: "text" },
  { name: "done", type: "bool", mono: true },
  { name: "created_at", type: "timestamptz", mono: true },
];

/** Seven sample rows: id, title, done, created_at. */
export const TODO_ROWS: [string, string, string, string][] = [
  ["3f2a…c91e", "Write the welcome e-mail", "false", "2026-12-14 09:12"],
  ["8b07…14d2", "Add a policy for shared lists", "true", "2026-12-14 09:40"],
  ["c4e9…7a03", "Resize avatars on upload", "false", "2026-12-14 10:05"],
  ["19d6…e2b8", "Invite the design team", "true", "2026-12-14 11:31"],
  ["e0a1…5f6c", "Back up before the import", "false", "2026-12-14 13:18"],
  ["7c52…0d94", "Turn on passkeys", "false", "2026-12-14 15:02"],
  ["a9f3…b417", "Archive last month's lists", "true", "2026-12-14 16:47"],
];

/** What SQL_QUERY returns on the sample rows: done = false, newest first. */
export const OPEN_TODO_ROWS: string[][] = TODO_ROWS.filter((r) => r[2] === "false")
  .sort((a, b) => b[3].localeCompare(a[3]))
  .map(([id, title, , created]) => [id, title, created]);

export const OPEN_TODO_COLUMNS: DataGridColumn[] = [
  { name: "id", type: "uuid", mono: true },
  { name: "title", type: "text" },
  { name: "created_at", type: "timestamptz", mono: true },
];
