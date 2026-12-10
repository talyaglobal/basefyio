import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";
import { getPublicApiUrl } from "@/lib/site-url";

const pageDescription =
  "basefyio CLI (basefyio): login, projects, migrations, types, and terminal workflows.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/cli", {
    title: "CLI Reference",
    description: pageDescription,
    openGraph: {
      title: "CLI Reference | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function CliDocs() {
  const apiUrl = getPublicApiUrl();

  return (
    <div>
      <h1>CLI Reference</h1>
      <p>
        The basefyio CLI lets you manage projects, push schemas, run
        migrations, generate types, and more — all from your terminal.
      </p>

      <h2>Installation</h2>
      <pre><code>{`npm install -g basefyio-cli
basefyio --help   # bf is the same program under a shorter name`}</code></pre>

      <h3>basefyio upgrade</h3>
      <p>Install the latest published version. <code>update</code> is an alias.</p>
      <pre><code>{`basefyio upgrade`}</code></pre>

      <h2>Authentication</h2>
      <h3>basefyio login</h3>

      <p>
        Log in to your basefyio account. The CLI opens your default browser,
        where you authenticate via auth service. After signing in you are shown a
        confirmation page — click <strong>Allow access</strong> to connect the
        CLI to your account, or <strong>Cancel</strong> to abort. The browser
        tab can be closed once the terminal confirms you are logged in.
      </p>
      <pre><code>{`basefyio login

# Custom API URL
basefyio login --api-url https://api.your-domain.com`}</code></pre>
      <p>
        Credentials are stored in <code>config.json</code> in your OS config folder for{" "}
        <code>basefyio-nodejs</code> (<code>~/.config/basefyio-nodejs/</code> on Linux), readable
        by you only. Run{" "}
        <code>basefyio login</code> again at any time to switch accounts.
      </p>
      <p>
        The CLI normally gets a session of its own: signing out of the dashboard
        does not sign it out, and it stays signed in while you use it at least
        once every 30 days. If you signed in to the dashboard with a password,
        the browser may ask you to confirm it once to create this separate
        session; you can skip that step and share the dashboard session instead.
        When a separate session is not possible (for example with an
        authenticator app after a password sign-in), the CLI shares the
        dashboard session, and the login tells you which one you got.
      </p>

      <h3>basefyio logout</h3>
      <p>
        Sign out and clear saved credentials. The CLI&apos;s own session is ended
        on the server; your dashboard stays signed in.
      </p>
      <pre><code>{`basefyio logout`}</code></pre>

      <h2>Project Setup</h2>

      <h3>basefyio init</h3>
      <p>Create a new project and link the current directory.</p>
      <pre><code>{`basefyio init
# Interactive — prompts for name, team, etc.

basefyio init --name my-app`}</code></pre>

      <h3>basefyio link</h3>
      <p>Link current directory to an existing project.</p>
      <pre><code>{`basefyio link --project-id <uuid>`}</code></pre>

      <h3>basefyio unlink</h3>
      <p>Remove project link from current directory.</p>
      <pre><code>{`basefyio unlink`}</code></pre>

      <h3>basefyio status</h3>
      <p>Show project info, credentials, and connection strings.</p>
      <pre><code>{`basefyio status

# Show API keys (masked by default)
basefyio status --show-keys`}</code></pre>

      <h2>Project Management</h2>

      <h3>basefyio projects</h3>
      <p>List all projects in your active team.</p>
      <pre><code>{`basefyio projects
# or
basefyio list`}</code></pre>

      <h3>basefyio projects:create</h3>
      <pre><code>{`basefyio projects:create --name "My App" --description "Production app"`}</code></pre>

      <h3>basefyio projects:delete</h3>
      <pre><code>{`basefyio projects:delete <projectId>`}</code></pre>

      <h2>Database</h2>

      <h3>basefyio db push</h3>
      <p>
        Push a local schema to the remote database. The first of{" "}
        <code>prisma/schema.prisma</code>, <code>db/schema.sql</code> or <code>schema.sql</code> is
        used. Shortcut: <code>basefyio push</code>.
      </p>
      <pre><code>{`basefyio db push

# Run any other SQL file
basefyio db execute --file changes.sql

# Shortcut
basefyio push`}</code></pre>

      <h3>basefyio db pull</h3>
      <p>Introspect the remote database and save schema locally.</p>
      <pre><code>{`basefyio db pull`}</code></pre>

      <h3>basefyio db reset</h3>
      <p>Drop all tables in the project database.</p>
      <pre><code>{`basefyio db reset
# Skips confirmation
basefyio db reset --force`}</code></pre>

      <h3>basefyio db seed</h3>
      <p>Run a seed file against the database.</p>
      <pre><code>{`basefyio db seed`}</code></pre>

      <h3>basefyio db dump</h3>
      <p>Export database schema as SQL.</p>
      <pre><code>{`basefyio db dump
basefyio db dump --output schema.sql`}</code></pre>

      <h3>basefyio db diff</h3>
      <p>Show differences between local Prisma schema and remote database.</p>
      <pre><code>{`basefyio db diff`}</code></pre>

      <h3>basefyio db execute</h3>
      <p>Run arbitrary SQL.</p>
      <pre><code>{`# From file
basefyio db execute --file query.sql

# Inline
basefyio db execute --query "SELECT * FROM users LIMIT 5"`}</code></pre>

      <h3>basefyio db vector</h3>
      <p>Turn pgvector (embeddings) on or off.</p>
      <pre><code>{`basefyio db vector status
basefyio db vector enable
basefyio db vector disable [--force]`}</code></pre>

      <h3>basefyio db rotate-password</h3>
      <p>Set a new project database password. One is generated unless you pass your own.</p>
      <pre><code>{`basefyio db rotate-password [--password <value>] [--force]`}</code></pre>

      <h3>basefyio db roles</h3>
      <p>
        Extra database roles with their own login, or NOLOGIN groups. Set the project role prefix
        before creating named roles.
      </p>
      <pre><code>{`basefyio db roles list
basefyio db roles create reporting [--label <text>] [--group] [--member-of <roles>]
basefyio db roles reset-password <role>
basefyio db roles drop <role>`}</code></pre>

      <h2>Inspect</h2>

      <h3>basefyio inspect</h3>
      <p>Show tables with row counts and sizes.</p>
      <pre><code>{`# All tables
basefyio inspect

# Specific table
basefyio inspect --table users`}</code></pre>

      <h2>Migrations</h2>

      <h3>basefyio migration new</h3>
      <p>Create a new migration file.</p>
      <pre><code>{`basefyio migration new add_orders_table`}</code></pre>

      <h3>basefyio migration up</h3>
      <p>Apply pending migrations.</p>
      <pre><code>{`# Apply all pending
basefyio migration up

# Apply one step
basefyio migration up --step 1

# Dry run (show SQL without executing)
basefyio migration up --dry-run`}</code></pre>

      <h3>basefyio migration down</h3>
      <p>Rollback migrations.</p>
      <pre><code>{`basefyio migration down
basefyio migration down --step 2
basefyio migration down --dry-run`}</code></pre>

      <h3>basefyio migration status</h3>
      <p>Show applied and pending migrations.</p>
      <pre><code>{`basefyio migration status`}</code></pre>

      <h2>Code Generation</h2>

      <h3>basefyio gen types</h3>
      <p>Generate TypeScript type definitions from your database schema.</p>
      <pre><code>{`basefyio gen types
# --output is a directory (default ./types); this writes src/types/database.ts
basefyio gen types --output src/types`}</code></pre>

      <h3>basefyio gen client</h3>
      <p>
        Write a small starter client. <code>--lang</code> is <code>typescript</code> (default),{" "}
        <code>javascript</code> or <code>python</code>; <code>--output</code> is a directory (default{" "}
        <code>./lib</code>). The generated file does not authenticate against the current API as
        written, so for an application use the <a href="/docs/sdk">SDKs</a>.
      </p>
      <pre><code>{`basefyio gen client
basefyio gen client --lang python --output src/lib`}</code></pre>

      <h2>Utilities</h2>

      <h3>basefyio logs</h3>
      <p>View SQL audit logs.</p>
      <pre><code>{`basefyio logs
basefyio logs --tail 50`}</code></pre>

      <h3>basefyio secrets</h3>
      <p>
        Manage the variables in the linked project&apos;s local <code>.env</code> file. Nothing is sent
        to the platform.
      </p>
      <pre><code>{`# List (values are masked)
basefyio secrets list

# Set
basefyio secrets set DATABASE_URL "database://..."

# Remove
basefyio secrets unset DATABASE_URL`}</code></pre>

      <h3>basefyio storage</h3>
      <p>
        Buckets and S3 access keys. A key works with any standard S3 client (AWS SigV4, path-style) and
        reaches only this project&apos;s buckets; its secret is printed once, at creation.
      </p>
      <pre><code>{`basefyio storage buckets
basefyio storage create-bucket invoices [--public]
basefyio storage delete-bucket invoices [--force]

# Endpoint, region, path-style and the bucket names an S3 client uses (no secrets)
basefyio storage status

basefyio storage keys
basefyio storage create-key "backup server"
basefyio storage revoke-key <keyId> [--force]`}</code></pre>

      <h2>Backups</h2>

      <h3>basefyio backup</h3>
      <p>Export the project (database, auth users, storage, configuration) as a .zip archive.</p>
      <pre><code>{`basefyio backup create [--out <file>] [--no-wait]
basefyio backup list [--kind auto|manual|all]
basefyio backup status <jobId>
basefyio backup download <jobId>`}</code></pre>

      <h3>basefyio restore</h3>
      <p>
        Restore from a local archive or a cloud backup. Tables in the archive are dropped and
        recreated; the command asks for confirmation first.
      </p>
      <pre><code>{`basefyio restore ./my-app-backup.zip
basefyio restore latest
basefyio restore latest --new-project my-app-copy`}</code></pre>

      <h2>Configuration</h2>
      <p>
        The CLI stores configuration in <code>.basefyio</code> in your project
        directory and credentials in <code>config.json</code> in your OS config folder for{" "}
        <code>basefyio-nodejs</code>, written with mode <code>0600</code>.
      </p>
      <pre><code>{`# .basefyio (project config)
{
  "projectId": "uuid",
  "apiUrl": "${apiUrl}"
}`}</code></pre>
    </div>
  );
}
