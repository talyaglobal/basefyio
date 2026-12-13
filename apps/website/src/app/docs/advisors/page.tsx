import type { Metadata } from "next";
import Link from "next/link";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { docsPath } from "@/lib/public-hosts";

const pageDescription =
  "Advisors scan a project database for security and performance problems: tables without row-level security, views that bypass it, missing indexes and slow queries, each with a fix you can copy.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/advisors", {
    title: "Advisors",
    description: pageDescription,
    openGraph: { title: "Advisors | basefyio Docs", description: pageDescription },
  });
}

export default function AdvisorsDocs() {
  return (
    <div>
      <h1>Advisors</h1>
      <p>
        Advisors read your project&apos;s database catalog and list what is likely to hurt: data that
        anyone with your public key can change, and tables that will get slow. Open{" "}
        <strong>Advisors</strong> in the project menu. Nothing is changed by a scan; every finding comes
        with a fix you can copy and run yourself in the SQL editor.
      </p>

      <h2>How a scan works</h2>
      <ul>
        <li>Each rule is one read-only catalog query. Only your own schemas are looked at; schemas owned by the platform or by the database engine are skipped, and so are tables that belong to an extension.</li>
        <li>A rule reports up to 200 findings. When a rule hits that cap the page says so (&quot;200+&quot;): fix what is listed and scan again.</li>
        <li>Findings are grouped by rule, sorted by severity and can be filtered. A group can copy all of its fix SQL at once.</li>
        <li>Results are cached for 60 seconds per project; choose <strong>Refresh</strong> to scan again.</li>
        <li>Severity is <strong>Error</strong> (anyone with your public key can read or change data), <strong>Warning</strong> or <strong>Info</strong>.</li>
      </ul>

      <h2>Security rules</h2>
      <table>
        <thead><tr><th>Rule</th><th>What it checks</th><th>Severity</th></tr></thead>
        <tbody>
          <tr>
            <td>Row-level security is off</td>
            <td>A table without row-level security. If <code>anon</code> or <code>authenticated</code> may insert, update or delete in it, the finding names who can change the data through the API.</td>
            <td>Error when one of them can write, Warning otherwise</td>
          </tr>
          <tr>
            <td>Row-level security is on but no policy exists</td>
            <td>A table with row-level security and no policy: the data API returns no rows and refuses every write. Fine if intended.</td>
            <td>Info</td>
          </tr>
          <tr>
            <td>View bypasses row-level security (<code>security_definer_view</code>)</td>
            <td>A view over a table with row-level security that does not have <code>security_invoker = true</code>. The view runs with its owner&apos;s rights, so the table&apos;s policies are not applied to whoever reads it. The fix is <code>ALTER VIEW … SET (security_invoker = true)</code>; on servers older than PostgreSQL 15 the fix takes the view away from the API roles instead.</td>
            <td>Error when <code>anon</code> can read it, Warning when <code>authenticated</code> can, Info when neither can yet</td>
          </tr>
          <tr>
            <td>Extension table or view readable by API users (<code>extension_relation_exposed</code>)</td>
            <td>A table or view that an extension created in one of your schemas (for example <code>pg_stat_statements</code> installed in <code>public</code>) and that <code>anon</code> or <code>authenticated</code> may read, so the data API serves it. PostGIS reference tables are left out. The fix revokes the API roles&apos; access; install extensions with <code>WITH SCHEMA extensions</code> to keep them out of the API.</td>
            <td>Error when <code>anon</code> can read it, Warning otherwise</td>
          </tr>
          <tr>
            <td>SECURITY DEFINER function without a fixed search_path</td>
            <td>A function that runs with its owner&apos;s rights but looks names up through the caller&apos;s <code>search_path</code>.</td>
            <td>Warning</td>
          </tr>
        </tbody>
      </table>
      <p>
        The SQL editor also warns when a script creates a view of that kind. Create new views with{" "}
        <code>CREATE VIEW … WITH (security_invoker = true) AS …</code>. See{" "}
        <Link href={docsPath("/docs/security")}>Security &amp; RLS</Link> for policies.
      </p>

      <h2>Performance rules</h2>
      <table>
        <thead><tr><th>Rule</th><th>What it checks</th><th>Severity</th></tr></thead>
        <tbody>
          <tr>
            <td>Foreign key without an index</td>
            <td>A foreign key whose columns have no index starting with them: joins and deletes in the referenced table scan the whole table. The fix is a <code>CREATE INDEX</code>; on a large, busy table run it as <code>CREATE INDEX CONCURRENTLY</code>.</td>
            <td>Warning</td>
          </tr>
          <tr>
            <td>Unused index</td>
            <td>A non-unique index that no query has used. Ignored: tables under 1 MB, indexes that back a constraint or a foreign key, and databases whose statistics are younger than 7 days.</td>
            <td>Info</td>
          </tr>
          <tr>
            <td>Table without a primary key</td>
            <td>Rows cannot be addressed one by one; the table editor, realtime updates and logical replication need a key.</td>
            <td>Info</td>
          </tr>
        </tbody>
      </table>

      <h2>Slow queries</h2>
      <p>
        The <strong>Slow queries</strong> card on the Advisors page, below the findings, lists the 20 statements with the highest average run
        time in this project&apos;s database: call count, mean, maximum and total time, and rows
        returned. It reads <code>pg_stat_statements</code>, so it needs that extension:
      </p>
      <ul>
        <li>If the extension is not on yet, the page turns it on for you. You can also enable it under <strong>Database → Extensions</strong>.</li>
        <li>If the database server does not load the library at start (<code>shared_preload_libraries</code>), the extension cannot collect anything and the page says so. On a self-hosted server add it there and restart the database server.</li>
        <li>The platform&apos;s own statements (session setup, catalog reads, the table editor and storage lookups) are hidden so your queries are not buried; a switch shows them.</li>
        <li>Statistics are per database and start when the extension is enabled, so a freshly enabled list is short until traffic arrives.</li>
      </ul>

      <h2>Over the API</h2>
      <pre><code>{`# Findings (category is optional: security | performance; refresh=true skips the 60 s cache)
GET /api/projects/{projectId}/advisors?category=security

# Slowest statements (includePlatform=true keeps the platform's own)
GET /api/projects/{projectId}/advisors/slow-queries`}</code></pre>
      <p>
        Both are read-only and need a dashboard session or an API token with the{" "}
        <code>schema:read</code> scope (see <Link href={docsPath("/docs/api-tokens")}>API tokens</Link>).
      </p>
    </div>
  );
}
