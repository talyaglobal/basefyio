import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getAppSignupUrl, getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "Quickstart: create a basefyio project, make a table and read and write it from your app in a few minutes.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/quickstart", {
    title: "Quickstart",
    description: pageDescription,
    openGraph: {
      title: "Quickstart | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function QuickstartDocs() {
  const apiUrl = getPublicApiUrl();

  return (
    <div>
      <h1>Quickstart</h1>
      <p>
        From nothing to a working database API in a few minutes: create a project, add a table, then
        read and write it from your app.
      </p>

      <h2>1. Create a project</h2>
      <p>
        <a href={getAppSignupUrl()}>Sign up</a>, then choose <strong>New project</strong> in the
        dashboard. Every project gets its own database, auth realm, storage and API keys.
        Creating one usually takes 20 to 60 seconds; the dialog shows what it is doing and how long
        it has been running, then opens the new project, which also appears in your project list.
      </p>
      <p>The form asks for:</p>
      <ul>
        <li><strong>Organization</strong> — where the project lives; its plan is shown next to the name.</li>
        <li><strong>GitHub</strong> (optional) — connect the organization&apos;s GitHub account to link a repository later.</li>
        <li><strong>Project name</strong> — 2–64 characters.</li>
        <li>
          <strong>Compute size</strong> — <em>Shared</em> runs your database on a shared PostgreSQL server; dedicated sizes
          reserve CPU and memory for the project where your plan and the region allow it.
        </li>
        <li><strong>Database password</strong> — type one or press <em>Generate</em>; left empty, one is generated for you.</li>
        <li><strong>Region</strong> — EU (Germany); your data stays in the EU.</li>
        <li>
          <strong>Data access</strong> — whether the Data API is on, whether new tables are granted to the API keys
          automatically, and whether new tables start with row-level security on. You can change these later under
          Settings.
        </li>
        <li><strong>Advanced configuration</strong> — an optional description and the database type you picked.</li>
      </ul>

      <h2>2. Add a table</h2>
      <p>
        Open <strong>Database</strong> in your project and create a table (for example{" "}
        <code>posts</code> with <code>id</code>, <code>title</code> and <code>status</code>
        columns), or run SQL in the SQL editor.
      </p>

      <h2>3. Get your keys</h2>
      <p>
        The <strong>Connection</strong> page shows the project ID, the anon key (safe in a browser)
        and the connection strings. From a terminal, <code>basefyio login</code> and{" "}
        <code>basefyio link --project-id &lt;uuid&gt;</code> write them to a <code>.env</code> for
        you — see the <a href="/docs/cli">CLI</a> page.
      </p>

      <h2>4. Query it</h2>
      <pre><code>{`npm install basefyio-js`}</code></pre>
      <pre><code>{`import { createClient } from 'basefyio-js'

const bf = createClient({
  apiUrl: '${apiUrl}',
  projectId: 'your-project-id',
  apiKey: 'your-anon-key',
})

await bf.from('posts').insert({ title: 'Hello', status: 'published' })

const { data, error } = await bf.from('posts').select().eq('status', 'published')`}</code></pre>
      <p>
        Using another language? The <a href="/docs/sdk#client-libraries">Client libraries</a> section of the
        SDK page has the install step and a first query for Python, Go, Dart / Flutter and Swift.
      </p>
      <p>The same table is available over plain HTTP:</p>
      <pre><code>{`curl "${apiUrl}/api/rest/v1/posts?select=*" \\
  -H "apikey: <anon-key>"`}</code></pre>
      <p>
        Row Level Security applies to the anon key: turn it on and add policies before you expose a
        table to the browser (see <a href="/docs/security">Security &amp; RLS</a>).
      </p>

      <h2>Next steps</h2>
      <ul>
        <li><a href="/docs/auth">Authentication</a> — sign up and sign in your own users.</li>
        <li><a href="/docs/storage">Storage</a> — buckets and file uploads.</li>
        <li><a href="/docs/realtime">Realtime</a> — subscribe to inserts, updates and deletes.</li>
        <li><a href="/docs/backups">Backups &amp; point-in-time recovery</a> — know how to undo a mistake.</li>
      </ul>
    </div>
  );
}
