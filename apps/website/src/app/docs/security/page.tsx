import type { Metadata } from "next";
import Link from "next/link";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { docsPath } from "@/lib/public-hosts";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/security", {
    title: "Security & Row-Level Security",
    description: "basefyio security model: API keys, JWT authentication, Row-Level Security (RLS) policies, and best practices.",
  });
}

export default function SecurityDocs() {
  return (
    <div>
      <h1>Security & Row-Level Security</h1>
      <p>
        basefyio uses a layered security model: API keys authenticate requests, JWT tokens identify users,
        and database Row-Level Security (RLS) policies control data access at the database level.
      </p>

      <h2>Authentication Flow</h2>
      <pre><code>{`Client → API Key (apikey header) → Platform API
  │
  ├── Anonymous access (anon key, no JWT)
  │   └── database role: anon
  │
  └── Authenticated access (anon key + JWT Bearer)
      └── database role: authenticated
          └── RLS policies filter rows based on auth.uid()

Server → Service Key (apikey header)
  └── database role: service_role (bypasses RLS)`}</code></pre>

      <h2>API Keys</h2>
      <table>
        <thead><tr><th>Key</th><th>Use In</th><th>RLS</th><th>Access Level</th></tr></thead>
        <tbody>
          <tr><td><strong>Anon Key</strong></td><td>Client-side (browser, mobile)</td><td>Enforced</td><td>Only rows allowed by RLS policies</td></tr>
          <tr><td><strong>Service Key</strong></td><td>Server-side only</td><td>Bypassed</td><td>Full access to all data</td></tr>
        </tbody>
      </table>
      <p><strong>Never expose your service key in client-side code, public repositories, or browser DevTools.</strong></p>

      <h2>JWT Tokens</h2>
      <p>
        When a user signs in, basefyio issues a JWT containing their user ID, email, and roles.
        The JWT is verified against the project&apos;s auth realm JWKS endpoint. Claims are
        exposed to RLS policies via helper functions.
      </p>
      <table>
        <thead><tr><th>Function</th><th>Returns</th><th>Example Usage</th></tr></thead>
        <tbody>
          <tr><td><code>auth.uid()</code></td><td>Current user ID (from JWT <code>sub</code>)</td><td><code>WHERE user_id = auth.uid()</code></td></tr>
          <tr><td><code>auth.jwt()</code></td><td>Full JWT claims as JSON</td><td><code>WHERE auth.jwt()-&gt;&gt;&apos;email&apos; = email</code></td></tr>
          <tr><td><code>auth.role()</code></td><td>Current role name</td><td><code>WHERE auth.role() = &apos;authenticated&apos;</code></td></tr>
          <tr><td><code>auth.email()</code></td><td>Current user email</td><td><code>WHERE owner_email = auth.email()</code></td></tr>
        </tbody>
      </table>

      <h2>Row-Level Security (RLS)</h2>
      <p>
        Every project database has RLS enabled with three pre-installed roles:
      </p>
      <ul>
        <li><code>anon</code> — Unauthenticated users (public access)</li>
        <li><code>authenticated</code> — Signed-in users (JWT verified)</li>
        <li><code>service_role</code> — Server-side data access (reads and writes every row, bypassing all RLS)</li>
      </ul>
      <p>
        The API automatically switches to the correct role based on the request&apos;s authentication context
        using <code>SET LOCAL ROLE</code> inside a transaction.
      </p>
      <p>
        All three are <strong>data</strong> roles: they hold table and function privileges, not schema
        privileges. None of them — <code>service_role</code> included — can run DDL such as
        <code> CREATE TABLE</code> or <code>CREATE VIEW</code>, so a project key cannot change your
        schema even if it leaks. Schema changes belong to the database owner; see
        <Link href={docsPath("/docs#schema-migrations")}> schema migrations</Link>.
      </p>

      <h3>Writing RLS Policies</h3>
      <p>Use the SQL Editor in the dashboard to create policies:</p>

      <pre><code>{`-- Users can only read their own data
CREATE POLICY "Users read own data" ON profiles
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- Users can insert their own profile
CREATE POLICY "Users insert own profile" ON profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid());

-- Users can update their own profile
CREATE POLICY "Users update own data" ON profiles
  FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Public data readable by everyone
CREATE POLICY "Public posts readable" ON posts
  FOR SELECT
  TO anon, authenticated
  USING (published = true);

-- Only authors can edit their posts
CREATE POLICY "Authors edit own posts" ON posts
  FOR UPDATE
  TO authenticated
  USING (author_id = auth.uid());`}</code></pre>

      <h3>Enable RLS on a Table</h3>
      <pre><code>{`-- Enable RLS (required before policies take effect)
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

-- Force RLS for table owner too (recommended)
ALTER TABLE profiles FORCE ROW LEVEL SECURITY;`}</code></pre>

      <h3 id="seeding-forced-rls">Seeding a table with FORCE ROW LEVEL SECURITY</h3>
      <p>
        A forced table applies its policies to the owner too, so an <code>INSERT</code> from the SQL Editor is
        refused. Start the same run with <code>SET LOCAL ROLE service_role;</code>: it bypasses RLS and ends
        with the run. (<code>SET ROLE</code> without <code>LOCAL</code> is refused.)
      </p>
      <pre><code>{`SET LOCAL ROLE service_role;
INSERT INTO profiles (user_id, name) VALUES ('7c9e…', 'Ada');`}</code></pre>

      <h2 id="importing-schemas">Checklist: importing a schema from Supabase</h2>
      <ul>
        <li>
          <strong><code>auth.uid()</code> returns uuid</strong> in projects created since December 2026, so{' '}
          <code>DEFAULT auth.uid()</code> and <code>user_id = auth.uid()</code> on uuid columns work unchanged. An
          older project returns text: <code>user_id = auth.uid()</code> on a uuid column then fails with{' '}
          <code>operator does not exist: uuid = text</code>. While nothing uses it yet, open Database → Policies and
          choose <em>Switch to uuid</em>; otherwise compare with <code>user_id::text = auth.uid()</code>. Check with{' '}
          <code>select pg_typeof(auth.uid())</code>. Projects imported from Supabase already have the uuid version.
          A text column compares with <code>owner_id = auth.uid()::text</code> in either case.
        </li>
        <li><strong><code>auth.email()</code></strong>, <code>auth.jwt()</code> and <code>auth.role()</code> exist and read the signed-in user&apos;s token.</li>
        <li>
          <strong>No <code>auth.users</code> table.</strong> Users live in the project&apos;s auth service, so drop
          <code> REFERENCES auth.users(id)</code> and keep <code>user_id uuid NOT NULL DEFAULT auth.uid()</code>. Keep
          names or emails you need in your own <code>profiles</code> table.
        </li>
        <li><strong><code>CREATE EXTENSION</code></strong>: turn extensions on from Database → Extensions and remove the line.</li>
        <li>
          <strong><code>GRANT</code>, <code>REVOKE</code>, <code>ALTER DEFAULT PRIVILEGES</code></strong> are refused in the SQL
          Editor. Settings → Data access grants new tables to <code>anon</code> and <code>authenticated</code>; for your own
          grants, run the migration with psql over the direct database connection, as the project owner.
        </li>
        <li><strong><code>SET ROLE service_role</code></strong>: use <code>SET LOCAL ROLE service_role;</code> (see above).</li>
        <li>
          <strong>Migration files</strong>: <em>Open .sql file</em> in the SQL Editor loads a file of up to 2 MB into a new
          tab. It is not run until you press Run, so you can apply the fixes above first. Larger dumps go over the direct
          database connection with psql.
        </li>
      </ul>

      <h2>Best Practices</h2>
      <ul>
        <li><strong>Always enable RLS</strong> on tables that store user data. Without RLS, the <code>anon</code> role can read everything.</li>
        <li><strong>Use the anon key for clients</strong>. The service key should only be used in server-side code (backend APIs, cron jobs, admin scripts).</li>
        <li><strong>Test policies thoroughly</strong>. Use the SQL Editor with different roles to verify access.</li>
        <li><strong>Avoid storing secrets</strong> in the database. Use environment variables for API keys, tokens, and passwords.</li>
        <li><strong>Rotate compromised keys</strong> from the project settings. Regenerate the anon or service key if you suspect a leak.</li>
        <li><strong>Use HTTPS</strong>. basefyio enforces HTTPS in production via Traefik with automatic Let&apos;s Encrypt certificates.</li>
      </ul>

      <h2>Dashboard two-factor authentication</h2>
      <p>
        Two-factor authentication is optional, and each user decides for their own account. Turn on an
        authenticator app under Account; signing in to the dashboard then asks for the 6-digit code after the
        password. You can turn it off again there with your password and a code. Organizations cannot make it
        mandatory for their members.
      </p>

      <h2>Data Engine Security</h2>
      <p>
        The Data Engine enforces tenant isolation differently from RLS:
      </p>
      <ul>
        <li>Every query has <code>_projectId</code> injected server-side as a mandatory filter</li>
        <li>This filter cannot be omitted or overridden by callers</li>
        <li>Documents from Project A are invisible to Project B, even in shared storage</li>
        <li>The Data Engine uses the same JWT/API key authentication as the REST API</li>
      </ul>

      <h2>Audit Logging</h2>
      <p>
        basefyio logs security-relevant events:
      </p>
      <ul>
        <li><strong>SQL Audit Log</strong> — Every SQL query executed, with user, duration, and result count</li>
        <li><strong>Project Activity Log</strong> — Table/column/row changes, auth config changes, imports, exports</li>
        <li><strong>Data Engine Outbox</strong> — Every document create/update/delete event</li>
        <li><strong>Root Audit Log</strong> — Platform-level actions (user management, team changes, billing)</li>
      </ul>
    </div>
  );
}
