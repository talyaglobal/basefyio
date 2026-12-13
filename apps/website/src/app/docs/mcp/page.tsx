import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "Connect an AI agent to basefyio over the Model Context Protocol, with an API token whose permissions decide exactly what it can read and change.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/mcp", {
    title: "MCP Server",
    description: pageDescription,
    openGraph: {
      title: "MCP Server | basefyio Docs",
      description: pageDescription,
    },
  });
}

const TOOLS: [string, string, string][] = [
  ["list_teams", "team:read", "Your teams, your role in each and how many projects they hold"],
  ["list_projects", "projects:read", "Active projects of one team, or of every team the token can reach"],
  ["get_project", "projects:read", "One project's details. Keys and passwords are never returned"],
  ["list_tables", "schema:read", "Tables with their schema and row count"],
  ["describe_table", "schema:read", "Columns, types, primary key and foreign keys of a table"],
  ["select_rows", "data:read", "One page of rows (up to 200), with free-text search and sorting"],
  ["insert_row", "data:write", "Insert one row and return it as stored"],
  ["update_rows", "data:write", "Update the rows that match, return the first one"],
  ["delete_row", "data:write", "Delete the first row that matches"],
  ["query_sql", "sql:read", "One read-only statement in a read-only transaction that is always rolled back"],
  ["run_sql", "sql:run", "Any SQL as the database owner, including writes, DDL and DROP"],
  ["list_buckets", "storage:read", "Storage buckets of a project"],
  ["list_objects", "storage:read", "One folder level of a bucket (up to 1,000 entries)"],
  ["create_bucket", "storage:write", "Create a bucket, private unless public is true"],
  ["delete_bucket", "storage:write", "Delete a bucket and every file in it"],
  ["list_s3_keys", "secrets:read", "S3 endpoint, region, bucket names and keys, never a secret"],
  ["create_s3_key", "secrets:write", "Create an S3 access key; the secret is in this answer only"],
  ["revoke_s3_key", "secrets:write", "Revoke an S3 access key from its next request"],
  ["list_db_roles", "secrets:read", "Extra database roles of a project, never a password"],
  ["create_db_role", "secrets:write", "Create an extra database role; the password is in this answer only"],
  ["reset_db_role_password", "secrets:write", "New generated password for a login role, in this answer only"],
  ["drop_db_role", "secrets:write", "Remove an extra database role; what it owns goes to the project owner"],
  ["list_auth_users", "auth:read", "End users of the project's authentication, 100 per page"],
];

export default function McpDocs() {
  const mcpUrl = `${getPublicApiUrl()}/api/mcp`;

  return (
    <div>
      <h1>MCP Server</h1>
      <p>
        basefyio runs a Model Context Protocol (MCP) server, so an AI agent such as Claude Code or
        Cursor can work with your projects: list tables, read rows, run SQL, browse storage. The agent
        signs in with an API token, and the token&apos;s permissions decide which tools it sees and what
        each call may do — reads and writes alike.
      </p>

      <h2>1. Create a token</h2>
      <p>
        In the dashboard open <strong>Account → API Tokens</strong> and choose{" "}
        <strong>Connect an AI agent</strong> (the button is on the token list page only), or{" "}
        <strong>Create Token</strong> for a blank form, where the <strong>Use preset</strong> button on the
        MCP (read-only) card does the same. Turn on
        only the permissions the agent needs. The <strong>MCP (read-only)</strong> preset selects the read
        permissions for teams, projects, schema, data, SQL, storage and auth users, and nothing that can
        change data. It leaves out <code>secrets:read</code>, so <code>list_s3_keys</code> and{" "}
        <code>list_db_roles</code> stay hidden until you turn that permission on yourself. The token is
        shown once; copy it then.
      </p>

      <h2>2. Put it in your environment</h2>
      <p>
        Keep the token out of files you commit. Store it in your project&apos;s environment and let the
        client read it from there:
      </p>
      <pre><code>{`# .env (keep it out of version control)
BASEFYIO_MCP_TOKEN=bf_pat_...`}</code></pre>
      <p>
        On Windows set it for the current session instead (<code>export</code> and{" "}
        <code>{"${VAR}"}</code> do not work in cmd):
      </p>
      <pre><code>{`# PowerShell
$env:BASEFYIO_MCP_TOKEN = "bf_pat_..."

# cmd
set BASEFYIO_MCP_TOKEN=bf_pat_...`}</code></pre>
      <p>
        If the client keeps the literal text <code>{"${BASEFYIO_MCP_TOKEN}"}</code> in its config (cmd
        does), pass the real token in the header yourself and keep that file out of version control.
      </p>

      <h2>3. Add the server to your client</h2>
      <h3>Claude Code</h3>
      <pre><code>{`claude mcp add --transport http basefyio ${mcpUrl} \\
  --header "Authorization: Bearer \${BASEFYIO_MCP_TOKEN}"`}</code></pre>

      <h3>Clients configured with mcpServers</h3>
      <p>
        For example a <code>.mcp.json</code> at the root of your project. The{" "}
        <code>{"${BASEFYIO_MCP_TOKEN}"}</code> placeholder is filled from the environment by clients that
        support it; check your client&apos;s documentation for its syntax.
      </p>
      <pre><code>{`{
  "mcpServers": {
    "basefyio": {
      "type": "http",
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer \${BASEFYIO_MCP_TOKEN}" }
    }
  }
}`}</code></pre>

      <h2>Tools and the permission each needs</h2>
      <p>
        A tool appears in the agent&apos;s tool list only when the token holds its permission, and the
        permission is checked again on every call.
      </p>
      <table>
        <thead>
          <tr><th>Tool</th><th>Permission</th><th>What it does</th></tr>
        </thead>
        <tbody>
          {TOOLS.map(([name, scope, desc]) => (
            <tr key={name}>
              <td><code>{name}</code></td>
              <td><code>{scope}</code></td>
              <td>{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>How access is enforced</h2>
      <ul>
        <li>
          <strong>Every request is checked afresh.</strong> The server keeps no session: a revoked or
          expired token is refused on its next request.
        </li>
        <li>
          <strong>Projects are checked on every call.</strong> A tool that names a project only runs when
          the token&apos;s owner is a member of that project&apos;s team. A token limited to one team cannot
          reach any other team&apos;s project.
        </li>
        <li>
          <strong>Read-only SQL is enforced by the database.</strong> <code>query_sql</code> accepts one
          SELECT, WITH, VALUES, TABLE or EXPLAIN statement, runs it in a read-only transaction and rolls it
          back, so a write hidden inside a function fails too.
        </li>
        <li>
          <strong>No secrets.</strong> No tool returns a database password, a project key or a connection
          string, and no tool rotates or reveals project keys or deletes a project. The exceptions, under{" "}
          <code>secrets:write</code>: <code>create_s3_key</code> returns the new key&apos;s secret once, and{" "}
          <code>create_db_role</code> and <code>reset_db_role_password</code> return the role&apos;s password once,
          as the dashboard does; the audit log does not keep them.
        </li>
        <li>
          <strong>Owner rights.</strong> Data and SQL tools act with the project owner&apos;s rights, as the
          dashboard does: row-level security does not filter them. <code>run_sql</code> can drop tables;
          give it only to agents you would trust in the SQL editor.
        </li>
        <li>
          <strong>Limits.</strong> 120 requests per minute per token, at most 200 rows per page, and an
          answer longer than 100,000 characters is cut and says so.
        </li>
        <li>
          <strong>Audit.</strong> Every tool call is recorded with the token, the tool, the project and
          the outcome — never the arguments.
        </li>
      </ul>

      <h2>Protocol details</h2>
      <ul>
        <li>Endpoint: <code>POST {mcpUrl}</code> (Streamable HTTP, stateless, JSON responses)</li>
        <li>Authentication: <code>Authorization: Bearer bf_pat_...</code>; dashboard sessions are not accepted</li>
        <li>
          A missing, revoked or expired token gets <code>401</code>; a token with no MCP permission gets{" "}
          <code>403</code>; a denied tool call returns an error result naming the reason
        </li>
      </ul>
    </div>
  );
}
