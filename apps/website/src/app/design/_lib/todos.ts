import type { DataGridColumn } from "@/ui/data-grid";

/** Sample rows for the specimen's table editor: obviously sample data, a todos table. */
export const TODO_COLUMNS: DataGridColumn[] = [
  { name: "id", type: "uuid", mono: true },
  { name: "title", type: "text" },
  { name: "done", type: "bool", mono: true },
  { name: "created_at", type: "timestamptz", mono: true },
];

export const TODO_ROWS: string[][] = [
  ["3f2a…c91e", "Write the welcome e-mail", "false", "2026-12-14 09:12"],
  ["8b07…14d2", "Add a policy for shared lists", "true", "2026-12-14 09:40"],
  ["c4e9…7a03", "Resize avatars on upload", "false", "2026-12-14 10:05"],
  ["19d6…e2b8", "Invite the design team", "true", "2026-12-14 11:31"],
  ["e0a1…5f6c", "Back up before the import", "false", "2026-12-14 13:18"],
  ["7c52…0d94", "Turn on sign-in with codes", "false", "2026-12-14 15:02"],
  ["a9f3…b417", "Archive last month's lists", "true", "2026-12-14 16:47"],
];

/** The minimal use of basefyio-js, as its README gives it (copied from the home hero). */
export const JS_EXAMPLE = `import { createClient } from 'basefyio-js';

const basefyio = createClient({
  projectId: 'YOUR_PROJECT_ID',
  apiKey: 'YOUR_ANON_KEY',
});

const { data, error } = await basefyio
  .from('todos')
  .select('*')
  .eq('done', false);`;

/** The same read over REST (copied from the home hero). */
export function curlExample(apiUrl: string): string {
  return `curl -G "${apiUrl}/api/rest/v1/todos" \\
  -d "select=*" -d "done=eq.false" \\
  -H "apikey: YOUR_ANON_KEY"`;
}

export const SQL_EXAMPLE = `-- Open todos, newest first
select id, title, created_at
from todos
where done = false
order by created_at desc
limit 20;`;
