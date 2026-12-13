import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "basefyio REST API: authentication headers, auto-generated queries, storage, and project-scoped endpoints.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/api", {
    title: "API Reference",
    description: pageDescription,
    openGraph: {
      title: "API Reference | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function ApiDocs() {
  const apiRoot = getPublicApiUrl();

  return (
    <div>
      <h1>API Reference</h1>
      <p>
        The basefyio REST API is available at{" "}
        <code>
          {apiRoot}/api
        </code>
        . All project-scoped
        endpoints require either a JWT token or an API key passed via the{" "}
        <code>apikey</code> header.
      </p>

      <h2>Authentication Headers</h2>
      <table>
        <thead>
          <tr>
            <th>Header</th>
            <th>Description</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><code>Authorization: Bearer &lt;jwt&gt;</code></td>
            <td>Platform JWT from login/signup</td>
          </tr>
          <tr>
            <td><code>apikey: &lt;anon-key | service-key | secret-key&gt;</code></td>
            <td>Project API key for SDK/public endpoints</td>
          </tr>
        </tbody>
      </table>
      <p>
        The anon key is public. Server keys have full access and belong on your server only: the service key
        (<code>bf_service_…</code>) and any number of secret keys (<code>bf_secret_…</code>), which you create, name and
        revoke under <strong>Connect → API Keys</strong>. A secret key is shown once, when it is created; the service key
        can be revealed there until an application first uses it, and rotated at any time. The anon key can be rotated there too; apps that ship it then need the new one. Server keys are accepted only
        in the <code>apikey</code> header, never in a query string.
      </p>

      {/* ── Public REST API ─────────────────────────── */}
      <h2>Public REST API (Auto-generated)</h2>
      <p>
        These endpoints use the API key and follow an auto-generated query
        interface. Base path: <code>/api/rest/v1</code>.
      </p>

      <h3>Select rows</h3>
      <pre><code>{`GET /api/rest/v1/:table?select=*&id=eq.1

Headers:
  apikey: <anon-key>

Query params:
  select    — columns to return (default: *)
  <column>  — filter value: eq.<v>, neq.<v>, gt.<v>, gte.<v>, lt.<v>, lte.<v>, like.<pattern>, ilike.<pattern>, is.null|true|false, in.(a,b,c)
  order     — column.asc or column.desc, optionally .nullsfirst / .nullslast (comma-separated)
  limit     — max rows
  offset    — skip rows`}</code></pre>
      <p>
        <strong>Where NULLs sort.</strong> Without <code>.nullsfirst</code> or{' '}
        <code>.nullslast</code>, a basefyio-js or basefyio-python request puts
        NULLs first in ascending order and last in descending order. A
        PostgREST-style request (supabase-js, postgrest-js) follows PostgreSQL:
        NULLs last when ascending, first when descending. Add{' '}
        <code>.nullsfirst</code> or <code>.nullslast</code> to get the same
        order from both, for example <code>order=price.desc.nullslast</code>.
        In basefyio-js, pass <code>{'{ nullsFirst: true }'}</code> or{' '}
        <code>{'{ nullsFirst: false }'}</code> to <code>order()</code>.
      </p>

      <h3>Response format</h3>
      <p>
        The same URL answers in one of two formats. The default (basefyio-js, basefyio-python,
        plain <code>fetch</code>) is <code>{'{ "data": [...], "count": N }'}</code> for reads and{' '}
        <code>{'{ "count": N }'}</code> for writes. PostgREST clients get bare arrays,{' '}
        <code>Content-Range</code>, <code>Prefer</code> hints and PostgREST errors; supabase-js and
        postgrest-js are recognised by their <code>X-Client-Info</code> and{' '}
        <code>Accept-Profile</code> headers. When a fetch wrapper drops those headers, name the
        format yourself:
      </p>
      <pre><code>{`# header (wins over the query parameter)
X-Basefyio-Compat: postgrest      # or: platform

# query parameter, for a client that cannot set headers
GET /api/rest/v1/todos?select=*&compat=postgrest`}</code></pre>
      <p>
        Every response carries <code>X-Basefyio-Dialect: postgrest</code> or{' '}
        <code>platform</code> so you can see which format answered. A column named{' '}
        <code>compat</code> still filters as usual (<code>?compat=eq.1</code>).
      </p>

      <h3>Insert rows</h3>
      <pre><code>{`POST /api/rest/v1/:table
Headers:
  apikey: <service-key>
  Content-Type: application/json
  Prefer: return=representation   # optional

Body: { "column1": "value", "column2": 123 }
  — or array for bulk insert —
Body: [{ "column1": "a" }, { "column1": "b" }]`}</code></pre>

      <h3>Upsert rows</h3>
      <pre><code>{`POST /api/rest/v1/:table?on_conflict=column   # default: the primary key
Headers:
  apikey: <service-key>
  Prefer: resolution=merge-duplicates          # or resolution=ignore-duplicates

Body: { "id": 7, "done": true }`}</code></pre>
      <p>
        <code>Prefer: return=minimal</code> answers with no body (201 for an insert, 204 for an update or delete).
        <code>limit</code> is capped at 1000, and a value that is not a whole number is a 400.
      </p>

      <h3>Update rows</h3>
      <pre><code>{`PATCH /api/rest/v1/:table?column=eq.value
Headers:
  apikey: <service-key>
  Content-Type: application/json
  Prefer: return=representation   # optional

Body: { "column1": "new-value" }`}</code></pre>

      <h3>Delete rows</h3>
      <pre><code>{`DELETE /api/rest/v1/:table?column=eq.value
Headers:
  apikey: <service-key>
  Prefer: return=representation   # optional`}</code></pre>

      <h3>Call a database function (rpc)</h3>
      <pre><code>{`POST /api/rest/v1/rpc/:function
Headers:
  apikey: <anon-or-service-key>
  Authorization: Bearer <user-access-token>   # for a signed-in user
  Content-Type: application/json

Body: { "product_id": 42, "qty": 2 }   # the function's argument names

200 → the function's rows, as an array`}</code></pre>
      <p>
        <code>GET /api/rest/v1/rpc/:function?product_id=42&amp;qty=2</code> calls a read-only function with its arguments in the
        query string; it runs in a read-only transaction, and a function that writes answers 405. A missing function or a
        missing required argument answers 400; a <code>SECURITY DEFINER</code> function called with only the anon key answers 403.
      </p>

      <h3>Native mode and PostgREST-compatible mode</h3>
      <p>
        The REST API answers in one of two formats. Requests from supabase-js and postgrest-js (they send{' '}
        <code>X-Client-Info</code>, <code>Accept-Profile</code> or a <code>vnd.pgrst</code> media type) get the
        PostgREST-compatible format; every other caller, including basefyio-js, gets the native format. Add{' '}
        <code>X-Basefyio-Compat: postgrest</code> to a raw HTTP request to opt in to the compatible format. Filters,
        ordering, paging and embeds work the same in both. An embed can name the table (<code>author:users(name)</code>), the
        foreign-key column (<code>author:author_id(name)</code>) or the constraint, and <code>comments(count)</code> returns{' '}
        <code>{`[{ "count": n }]`}</code> instead of the rows.
      </p>
      <ul>
        <li>List body: native <code>{`{ "data": [...], "count": n }`}</code>; compatible: a bare array.</li>
        <li>
          Row count: native returns it in the body and sends no <code>Content-Range</code>; compatible sends{' '}
          <code>Content-Range: 0-9/n</code> with <code>Prefer: count=exact</code> and answers 206 for a partial page.
        </li>
        <li>
          <code>rpc</code> returning a scalar: native an array of rows (<code>[{`{ "add": 5 }`}]</code>); compatible the
          bare value (<code>5</code>).
        </li>
        <li>Unknown table: native 400 with code <code>PGRST205</code>; compatible 404 <code>PGRST205</code>.</li>
        <li>Unknown function in <code>rpc</code>: 404 with code <code>PGRST202</code> in both.</li>
        <li>
          Errors: native <code>{`{ statusCode, message, code?, timestamp }`}</code>; compatible{' '}
          <code>{`{ code, message, details, hint }`}</code>.
        </li>
      </ul>

      <h3>Schemas other than public</h3>
      <p>
        The REST API serves the <code>public</code> schema by default. A project owner or admin can expose more schemas with{' '}
        <code>PATCH /api/projects/:id/rest-schemas</code> and <code>{`{ "exposedSchemas": ["r6s"] }`}</code> (dashboard session only).
        A PostgREST or supabase-js client then picks one per request: <code>Accept-Profile</code> for reads,{' '}
        <code>Content-Profile</code> for writes and rpc.
      </p>
      <pre><code>{`GET /api/rest/v1/items?select=*
Headers:
  apikey: <anon-key>
  Accept-Profile: r6s

// supabase-js
const { data } = await supabase.schema('r6s').from('items').select('*')`}</code></pre>
      <p>
        No header means <code>public</code>. A schema that is not exposed answers 406 <code>PGRST106</code> listing the ones
        that are. Exposing a schema grants nothing: give the API roles <code>USAGE</code> on it and privileges on its tables
        yourself, and row-level security applies as in <code>public</code>. System schemas (<code>pg_*</code>,{' '}
        <code>information_schema</code>, <code>auth</code>, <code>storage</code>, <code>extensions</code>, …) cannot be exposed.
        Realtime events are sent for <code>public</code> tables only.
      </p>
      <p>
        <strong>Value formats.</strong> By default <code>numeric</code> comes back as a string and <code>date</code> /{' '}
        <code>timestamp</code> / <code>timestamptz</code> as ISO strings in UTC. Turn on{' '}
        <strong>Settings → REST value formats</strong> (or <code>PATCH /api/projects/:id/rest-value-formats</code> with{' '}
        <code>{`{ "postgrestTypes": true }`}</code>) to get PostgREST&apos;s formats: <code>numeric</code> as a JSON number,{' '}
        <code>&quot;2026-12-13&quot;</code> for a date and <code>&quot;2026-12-13T10:00:00+00:00&quot;</code> for a timestamptz.
        It is off by default, so existing apps see no change.
      </p>

      {/* ── SDK Auth ────────────────────────────────── */}
      <h2>SDK Auth Endpoints</h2>
      <p>
        Project user authentication. Base path: <code>/api/rest/v1/auth</code>.
        Requires <code>apikey</code> header.
      </p>

      <h3>Sign Up</h3>
      <pre><code>{`POST /api/rest/v1/auth/signup
Body: {
  "email": "user@example.com",
  "password": "secret123",
  "firstName": "John",   // optional
  "lastName": "Doe"      // optional
}

Response: { accessToken, refreshToken, expiresIn, user }`}</code></pre>

      <h3>Sign In</h3>
      <pre><code>{`POST /api/rest/v1/auth/signin
Body: { "email": "user@example.com", "password": "secret123" }

Response: { accessToken, refreshToken, expiresIn, user }`}</code></pre>

      <h3>Verify Email</h3>
      <pre><code>{`POST /api/rest/v1/auth/verify-email
Body: { "otp": "123456" }`}</code></pre>

      <h3>Forgot Password</h3>
      <pre><code>{`POST /api/rest/v1/auth/forgot-password
Body: { "email": "user@example.com" }`}</code></pre>

      <h3>Reset Password</h3>
      <pre><code>{`POST /api/rest/v1/auth/reset-password
Body: { "otp": "123456", "newPassword": "newsecret123", "email": "user@example.com" }
// "email" is optional but binds the code to that account.
// A missing "email" (forgot-password) or "otp" / "newPassword" (reset-password) answers 400 naming the field.`}</code></pre>

      <h3>Magic Link</h3>
      <pre><code>{`POST /api/rest/v1/auth/magic-link
Body: { "email": "user@example.com" }

POST /api/rest/v1/auth/magic-link/verify
Body: { "otp": "123456" }`}</code></pre>

      <h3>OAuth</h3>
      <pre><code>{`GET /api/rest/v1/auth/signin/:provider?redirect_to=https://myapp.com/callback
  — provider: google, github
  — Returns: { url } — redirect user to this URL

GET /api/rest/v1/auth/callback/:projectId/:provider
  — auth service redirects here after OAuth
  — Redirects to your app with tokens in URL hash`}</code></pre>

      <h3>Refresh Token</h3>
      <pre><code>{`POST /api/rest/v1/auth/refresh
Body: { "refreshToken": "..." }

Response: { accessToken, refreshToken, expiresIn }`}</code></pre>

      <h3>Get Current User</h3>
      <pre><code>{`GET /api/rest/v1/auth/me
Headers:
  Authorization: Bearer <access-token>

Response: { id, email, username, emailVerified, ... }`}</code></pre>

      <h3>Sign Out</h3>
      <pre><code>{`POST /api/rest/v1/auth/signout
Body: { "refreshToken": "..." }          — end this session
  or: { "scope": "others" | "global" }   — with Authorization: Bearer <access-token>

Response: 204`}</code></pre>

      <h3 id="anonymous-users">Anonymous Users</h3>
      <pre><code>{`POST /api/rest/v1/auth/signin/anonymous
Body: { "captchaToken"?: "..." }
  — 403 unless the project allows anonymous sign-in (Auth > Settings)
  — rate-limited per client IP and per project per day (429)

Response: { accessToken, refreshToken, expiresIn, userId, emailVerified: false, isAnonymous: true }

POST /api/rest/v1/auth/anonymous/upgrade
Headers: Authorization: Bearer <anonymous access-token>
Body: { "email": "...", "password": "...", "firstName"?: "...", "lastName"?: "..." }

Response: tokens for the same user id, isAnonymous: false`}</code></pre>
      <p>
        The tokens of an anonymous user carry the claim <code>is_anonymous</code>; read it in a policy with{" "}
        <code>{`coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)`}</code>.
      </p>

      <h3>Second Factor (MFA)</h3>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/mfa/challenge</code></td><td>Finish a sign-in that returned <code>mfaRequired</code>: <code>{`{ challengeId, code }`}</code> or <code>{`{ challengeId, recoveryCode }`}</code></td></tr>
          <tr><td>GET</td><td><code>/api/rest/v1/auth/mfa</code></td><td>The user&apos;s second-factor status</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/mfa/enroll</code></td><td>Start enrolling an authenticator app (returns <code>otpauthUrl</code>)</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/mfa/verify-enrollment</code></td><td>Confirm the first code; returns recovery codes</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/mfa/disable</code></td><td>Turn the factor off (needs a code)</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/mfa/recovery-codes</code></td><td>Replace the recovery codes</td></tr>
        </tbody>
      </table>

      <h3>Other Auth Endpoints</h3>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/change-email</code></td><td>Request email change</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/change-email/verify</code></td><td>Confirm email change</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/reauth</code></td><td>Request re-authentication</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/reauth/verify</code></td><td>Verify re-auth OTP</td></tr>
          <tr><td>POST</td><td><code>/api/rest/v1/auth/invite</code></td><td>Invite user (service key only)</td></tr>
        </tbody>
      </table>

      {/* ── Project Management ──────────────────────── */}
      <h2>Project Management</h2>
      <p>Requires platform JWT. Base path: <code>/api/projects</code>.</p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>POST</td><td><code>/projects</code></td><td>Create project (201 when ready; with <code>?async=1</code> or <code>{`"async": true`}</code>, 202 while it is set up)</td></tr>
          <tr><td>GET</td><td><code>/projects?teamId=...</code></td><td>List projects</td></tr>
          <tr><td>GET</td><td><code>/projects/:id</code></td><td>Get project details (never the database password or service key)</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/provisioning</code></td><td>Setup status and steps of an async create</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/provisioning/retry</code></td><td>Set up a <code>FAILED</code> project again</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/secrets/reveal</code></td><td>Reveal the connection credentials (dashboard session; owners, admins, database password permission; logged)</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id</code></td><td>Delete project</td></tr>
        </tbody>
      </table>

      <h3>Async create</h3>
      <p>
        Without the flag, <code>POST /api/projects</code> answers when the project is ready, as it always has.
        With <code>?async=1</code> (or <code>{`"async": true`}</code> in the body) the name, permission, plan limit and
        identity service are checked first, the project is saved with <code>status: &quot;PROVISIONING&quot;</code> and the
        call answers <code>202</code> with the project id and a <code>provisioning</code> object
        (<code>steps</code>: database, authentication, API; each <code>pending</code>, <code>running</code>,
        <code>done</code> or <code>failed</code>). Poll <code>GET /api/projects/:id/provisioning</code> every few seconds
        until <code>status</code> is <code>ACTIVE</code>, or <code>FAILED</code> with an <code>error</code>. A failed setup
        removes everything created for it; retry it or delete the project. A setup still running after 10 minutes is
        marked <code>FAILED</code>. A <code>PROVISIONING</code> project counts toward the plan&apos;s project limit, a
        <code>FAILED</code> one does not. While a project is being set up its other routes answer <code>409</code>
        (<code>PROJECT_PROVISIONING</code> or <code>PROJECT_PROVISIONING_FAILED</code>). Dedicated compute sizes are always
        created synchronously, so accept both <code>201</code> and <code>202</code>.
      </p>

      {/* ── Table Management ────────────────────────── */}
      <h2>Table Management</h2>
      <p>Requires JWT or API key.</p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>GET</td><td><code>/projects/:id/tables</code></td><td>List tables</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/tables</code></td><td>Create table</td></tr>
          <tr><td>PATCH</td><td><code>/projects/:id/tables/:name</code></td><td>Rename table</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id/tables/:name</code></td><td>Drop table</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/tables/:name/columns</code></td><td>List columns</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/tables/:name/columns</code></td><td>Add column</td></tr>
          <tr><td>PUT</td><td><code>/projects/:id/tables/:name/columns/:col</code></td><td>Edit column</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id/tables/:name/columns/:col</code></td><td>Delete column</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/tables/:name/rows</code></td><td>Get rows</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/tables/:name/rows</code></td><td>Insert row</td></tr>
          <tr><td>PUT</td><td><code>/projects/:id/tables/:name/rows</code></td><td>Update row (body includes <code>pkWhere</code> + <code>data</code>)</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id/tables/:name/rows</code></td><td>Delete row</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/tables/:name/foreign-keys</code></td><td>List FK</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/tables/:name/foreign-keys</code></td><td>Add FK</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id/tables/:name/foreign-keys/:fk</code></td><td>Delete FK</td></tr>
        </tbody>
      </table>

      {/* ── Storage ─────────────────────────────────── */}
      <h2>Storage</h2>
      <p>S3-compatible file storage. Requires JWT or API key.</p>
      <table>
        <thead>
          <tr><th>Method</th><th>Path</th><th>Description</th></tr>
        </thead>
        <tbody>
          <tr><td>GET</td><td><code>/projects/:id/storage/buckets</code></td><td>List buckets</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/storage/buckets</code></td><td>Create bucket</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id/storage/buckets/:name</code></td><td>Delete bucket</td></tr>
          <tr><td>PATCH</td><td><code>/projects/:id/storage/buckets/:name</code></td><td>Toggle public</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/storage/buckets/:name/objects?prefix=</code></td><td>List objects</td></tr>
          <tr><td>POST</td><td><code>/projects/:id/storage/buckets/:name/objects?path=</code></td><td>Upload (multipart)</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/storage/buckets/:name/objects/download?path=</code></td><td>Download object</td></tr>
          <tr><td>GET</td><td><code>/projects/:id/storage/buckets/:name/objects/url?path=</code></td><td>Signed URL</td></tr>
          <tr><td>DELETE</td><td><code>/projects/:id/storage/buckets/:name/objects</code></td><td>Delete objects</td></tr>
        </tbody>
      </table>

      {/* ── SQL ─────────────────────────────────────── */}
      <h2>SQL Execution</h2>
      <pre><code>{`POST /api/sql/execute
Headers:
  Authorization: Bearer <jwt>
Body: {
  "projectId": "...",
  "query": "SELECT * FROM users LIMIT 10"
}

Response: { columns: [...], rows: [...], rowCount, duration }`}</code></pre>

      <h3>When a statement is refused</h3>
      <p>
        The SQL guard checks the whole script before anything runs, and answers <code>400</code> with a
        message that names the refused pattern. Nothing from the script is executed. Common cases and the
        way forward:
      </p>
      <table>
        <thead><tr><th>Refused</th><th>Do instead</th></tr></thead>
        <tbody>
          <tr><td><code>CREATE EXTENSION</code></td><td>Turn the extension on under <strong>Database → Extensions</strong> and remove the line.</td></tr>
          <tr><td><code>GRANT</code>, <code>REVOKE</code>, <code>ALTER DEFAULT PRIVILEGES</code></td><td><strong>Settings → Data access</strong> grants new tables to <code>anon</code> and <code>authenticated</code>. For your own grants, run the migration over the direct database connection, where it runs as the project owner.</td></tr>
          <tr><td><code>SET ROLE service_role</code></td><td>Use <code>SET LOCAL ROLE service_role;</code> as the first statement of the same run. It ends with the run and bypasses row-level security, so it can seed tables that force it.</td></tr>
          <tr><td><code>COPY</code></td><td>Use the table editor&apos;s CSV import, or <code>\copy</code> from psql over the direct connection.</td></tr>
          <tr><td><code>CREATE TABLE</code>, <code>CREATE POLICY</code>, <code>CREATE VIEW</code> and other schema statements</td><td>Allowed for the dashboard owner and the service key, refused for a request that uses only the anon key.</td></tr>
        </tbody>
      </table>
      <p>
        A script runs as one transaction: if any statement fails, none of it is kept. Send{" "}
        <code>&quot;separateStatements&quot;: true</code> (the SQL editor&apos;s <em>Run statements
        separately</em> switch) to run each statement on its own; a failing statement is reported and the
        next one still runs. A statement is stopped after 30 seconds. Full list:{" "}
        <a href="https://github.com/talyaglobal/basefyio/blob/main/docs/reference/sql-api.md">docs/reference/sql-api.md</a>.
      </p>

      <h2>Errors to handle</h2>
      <table>
        <thead><tr><th>Status</th><th>Meaning</th><th>What to do</th></tr></thead>
        <tbody>
          <tr><td><code>400</code></td><td>Validation, a refused SQL statement, or a Postgres error in your SQL (the message is the database&apos;s).</td><td>Fix the request.</td></tr>
          <tr><td><code>401</code> / <code>403</code></td><td>Missing or wrong key or token, or a key that is not allowed to do this.</td><td>Check the key and the user&apos;s token.</td></tr>
          <tr><td><code>413</code> / <code>415</code></td><td>A storage upload is over the bucket&apos;s size limit, or its type is not allowed.</td><td>See <a href="/docs/storage">Storage</a>.</td></tr>
          <tr><td><code>423</code></td><td>The project is <strong>deactivated</strong> (<code>code: &quot;project_deactivated&quot;</code>). REST, RPC, auth, realtime and public storage URLs all refuse, and open realtime streams are closed. Requests do not wake it.</td><td>A team member reactivates it from the dashboard; the dashboard keeps working meanwhile.</td></tr>
          <tr><td><code>429</code></td><td>The project used its plan&apos;s request rate (<code>rate_limited</code>).</td><td>Retry after <code>Retry-After</code> seconds, with jitter.</td></tr>
          <tr><td><code>503</code></td><td>The API is at its concurrency limit or restarting (<code>overloaded</code>).</td><td>Retry idempotent requests after <code>Retry-After</code>.</td></tr>
        </tbody>
      </table>
    </div>
  );
}
