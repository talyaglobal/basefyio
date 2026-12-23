import { Command } from 'commander';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(__dirname, '..', 'package.json'), 'utf-8'));

const program = new Command();

program
  .name('basefyio')
  .description('basefyio CLI — manage your basefyio projects')
  .version(pkg.version);

// ── Authentication ──────────────────────────────────────────

// Proactively refresh the access token before every command so the CLI session
// stays alive until the user explicitly runs `basefyio logout`.
program.hook('preAction', async (thisCommand) => {
  const cmdName = thisCommand.args?.[0] ?? thisCommand.name();
  // Skip refresh for login/logout — they manage tokens themselves
  if (cmdName === 'login' || cmdName === 'logout') return;
  const { ensureFreshToken } = await import('./lib/api.js');
  await ensureFreshToken();
});

program
  .command('login')
  .description('Authenticate with the basefyio platform')
  .option('--api-url <url>', 'Platform API URL (default: https://api.basefyio.com)')
  .action(async (options) => {
    const { loginCommand } = await import('./commands/login.js');
    await loginCommand(options);
  });

program
  .command('logout')
  .description('Sign out and clear saved credentials')
  .action(async () => {
    const { logoutCommand } = await import('./commands/logout.js');
    await logoutCommand();
  });

program
  .command('upgrade')
  .alias('update')
  .description('Update the basefyio CLI to the latest published version')
  .action(async () => {
    const { upgradeCommand } = await import('./commands/upgrade.js');
    await upgradeCommand();
  });

// ── Project lifecycle ───────────────────────────────────────

program
  .command('init')
  .description('Create a new basefyio project and link it to the current directory')
  .option('-n, --name <name>', 'Project name')
  .action(async (options) => {
    const { initCommand } = await import('./commands/init.js');
    await initCommand(options);
  });

program
  .command('link')
  .description('Link current directory to an existing remote project')
  .option('--project-id <id>', 'Project ID to link directly')
  .option('--no-env', 'Link only: do not write credentials to .env')
  .option('--force-env', 'Write .env even in your home directory')
  .action(async (options) => {
    const { linkCommand } = await import('./commands/link.js');
    await linkCommand(options);
  });

program
  .command('unlink')
  .description('Remove the project link from the current directory')
  .action(async () => {
    const { unlinkProject } = await import('./commands/link.js');
    await unlinkProject();
  });

// ── Project info ────────────────────────────────────────────

program
  .command('status')
  .description('Show credentials, keys, and connection info for the linked project')
  .option('--show-keys', 'Reveal secret values instead of masking them')
  .action(async (options) => {
    const { statusCommand } = await import('./commands/status.js');
    await statusCommand(options);
  });

program
  .command('projects')
  .alias('list')
  .description('List the projects of every team you belong to (--team to filter)')
  .option('--team <name>', 'Only list the projects of this team (name, slug or id)')
  .action(async (options) => {
    const { projectsCommand } = await import('./commands/projects.js');
    await projectsCommand(options);
  });

program
  .command('projects:create')
  .description('Create a new project without linking')
  .option('-n, --name <name>', 'Project name')
  .option('-d, --description <description>', 'Project description')
  .action(async (options) => {
    const { createProject } = await import('./commands/projects.js');
    await createProject(options);
  });

program
  .command('projects:delete <projectId>')
  .description('Delete a remote project (requires confirmation)')
  .action(async (projectId) => {
    const { deleteProject } = await import('./commands/projects.js');
    await deleteProject(projectId);
  });

// ── Database ────────────────────────────────────────────────

const db = program
  .command('db')
  .description('Manage the project database');

db.command('push')
  .description('Push local schema to the project database')
  .action(async () => {
    const { dbPush } = await import('./commands/db.js');
    await dbPush();
  });

db.command('pull')
  .description('Introspect the remote database and save schema locally')
  .action(async () => {
    const { dbPull } = await import('./commands/db.js');
    await dbPull();
  });

db.command('reset')
  .description('Drop all tables in the project database')
  .option('-f, --force', 'Skip confirmation prompt')
  .action(async (options) => {
    const { dbReset } = await import('./commands/db.js');
    await dbReset(options);
  });

db.command('seed')
  .description('Run the seed file against the project database')
  .action(async () => {
    const { dbSeed } = await import('./commands/db.js');
    await dbSeed();
  });

db.command('dump')
  .description('Dump the full database schema to SQL')
  .option('-o, --output <file>', 'Output file', 'schema.sql')
  .action(async (options) => {
    const { dbDump } = await import('./commands/db.js');
    await dbDump(options);
  });

db.command('diff')
  .description('Show schema differences between local Prisma schema and remote database')
  .action(async () => {
    const { dbDiff } = await import('./commands/db.js');
    await dbDiff();
  });

db.command('execute')
  .description('Execute a SQL file or inline query against the project database')
  .option('-f, --file <path>', 'SQL file to execute')
  .option('-q, --query <sql>', 'SQL query to run directly')
  .action(async (options) => {
    const { dbExecute } = await import('./commands/db.js');
    await dbExecute(options);
  });

const dbVector = db
  .command('vector')
  .description('Turn pgvector (embeddings) on or off for the project database');

dbVector
  .command('status')
  .description('Show whether pgvector is enabled')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .action(async (options) => {
    const { dbVectorCommand } = await import('./commands/db-admin.js');
    await dbVectorCommand('status', options);
  });

dbVector
  .command('enable')
  .description('Install the pgvector extension and the embedding tables')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .action(async (options) => {
    const { dbVectorCommand } = await import('./commands/db-admin.js');
    await dbVectorCommand('enable', options);
  });

dbVector
  .command('disable')
  .description('Turn pgvector off (the embedding tables are kept)')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .option('-f, --force', 'Skip confirmation prompt')
  .action(async (options) => {
    const { dbVectorCommand } = await import('./commands/db-admin.js');
    await dbVectorCommand('disable', options);
  });

db.command('rotate-password')
  .description('Rotate the project database password (generated unless --password is given)')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .option('--password <value>', 'Use this password instead of a generated one')
  .option('-f, --force', 'Skip confirmation prompt')
  .action(async (options) => {
    const { dbRotatePassword } = await import('./commands/db-admin.js');
    await dbRotatePassword(options);
  });

const dbRoles = db
  .command('roles')
  .description('Extra database roles: their own login, or a NOLOGIN group (see the connect docs)');

dbRoles
  .command('list')
  .description('List the extra database roles (never their passwords)')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print JSON')
  .action(async (options) => {
    const { dbRolesList } = await import('./commands/db-roles.js');
    await dbRolesList(options);
  });

dbRoles
  .command('create [name]')
  .description('Create a role; with [name] it is <prefix>_<name> (set the project role prefix first)')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .option('--label <text>', 'Label shown in the dashboard (default: the name)')
  .option('--group', 'Create a NOLOGIN group role instead of a login role')
  .option('--member-of <roles>', "Comma list of roles to join (a named role: this project's groups only)")
  .option('--json', 'Print JSON')
  .action(async (name, options) => {
    const { dbRolesCreate } = await import('./commands/db-roles.js');
    await dbRolesCreate(name, options);
  });

dbRoles
  .command('reset-password <role>')
  .description('Give a login role a new generated password (by role name, label or id)')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .option('-f, --force', 'Skip confirmation prompt')
  .action(async (role, options) => {
    const { dbRolesResetPassword } = await import('./commands/db-roles.js');
    await dbRolesResetPassword(role, options);
  });

dbRoles
  .command('drop <role>')
  .description('Remove a role; what it owns is handed to the project owner first')
  .option('-p, --project <id>', 'Project id (default: the linked project)')
  .option('-f, --force', 'Skip confirmation prompt')
  .action(async (role, options) => {
    const { dbRolesDrop } = await import('./commands/db-roles.js');
    await dbRolesDrop(role, options);
  });

// ── Inspect ─────────────────────────────────────────────────

program
  .command('inspect')
  .description('Show database tables, columns, sizes, and row counts')
  .option('-t, --table <name>', 'Inspect a specific table')
  .action(async (options) => {
    const { inspectCommand } = await import('./commands/inspect.js');
    await inspectCommand(options);
  });

// ── Code generation ─────────────────────────────────────────

const gen = program
  .command('gen')
  .description('Generate code from the project database');

gen.command('types')
  .description('Generate TypeScript types from the database schema')
  .option('-o, --output <path>', 'Output directory', './types')
  .action(async (options) => {
    const { genTypes } = await import('./commands/gen.js');
    await genTypes(options);
  });

gen.command('client')
  .description('Generate a ready-to-use API client')
  .option('-l, --lang <language>', 'Language: typescript | javascript | python', 'typescript')
  .option('-o, --output <path>', 'Output directory', './lib')
  .action(async (options) => {
    const { genClient } = await import('./commands/gen.js');
    await genClient(options);
  });

// ── Migrations ──────────────────────────────────────────────

const migration = program
  .command('migration')
  .alias('migrate')
  .description('Manage database migrations');

migration
  .command('new <name>')
  .description('Create a new migration file')
  .action(async (name) => {
    const { migrationNew } = await import('./commands/migration.js');
    await migrationNew(name);
  });

migration
  .command('up')
  .description('Apply pending migrations')
  .option('-s, --step <n>', 'Apply at most N migrations')
  .option('--dry-run', 'Preview without applying')
  .action(async (options) => {
    const { migrationUp } = await import('./commands/migration.js');
    await migrationUp(options);
  });

migration
  .command('down')
  .description('Rollback the last applied migration')
  .option('-s, --step <n>', 'Roll back N migrations (default: 1)')
  .option('--dry-run', 'Preview without rolling back')
  .action(async (options) => {
    const { migrationDown } = await import('./commands/migration.js');
    await migrationDown(options);
  });

migration
  .command('status')
  .alias('list')
  .description('Show applied and pending migrations')
  .action(async () => {
    const { migrationStatus } = await import('./commands/migration.js');
    await migrationStatus();
  });

// ── Storage ─────────────────────────────────────────────────

const storage = program
  .command('storage')
  .description('Manage storage buckets and S3 access keys');

storage
  .command('buckets')
  .description("List the project's buckets")
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--json', 'Machine-readable output')
  .action(async (options) => {
    const { storageBuckets } = await import('./commands/storage.js');
    await storageBuckets(options);
  });

storage
  .command('create-bucket <name>')
  .description('Create a bucket (private unless --public)')
  .option('--public', 'Make every file readable at its URL')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--json', 'Machine-readable output')
  .action(async (name, options) => {
    const { storageCreateBucket } = await import('./commands/storage.js');
    await storageCreateBucket(name, options);
  });

storage
  .command('delete-bucket <name>')
  .description('Delete a bucket and every file in it')
  .option('-f, --force', 'Skip the confirmation prompt')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .action(async (name, options) => {
    const { storageDeleteBucket } = await import('./commands/storage.js');
    await storageDeleteBucket(name, options);
  });

storage
  .command('keys')
  .description("List the project's S3 access keys (secrets are never shown)")
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--json', 'Machine-readable output')
  .action(async (options) => {
    const { storageKeys } = await import('./commands/storage.js');
    await storageKeys(options);
  });

storage
  .command('create-key <name>')
  .description('Create an S3 access key for standard S3 clients; the secret is shown once')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--json', 'Machine-readable output (includes the secret)')
  .action(async (name, options) => {
    const { storageCreateKey } = await import('./commands/storage.js');
    await storageCreateKey(name, options);
  });

storage
  .command('revoke-key <keyId>')
  .description('Revoke an S3 access key')
  .option('-f, --force', 'Skip the confirmation prompt')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .action(async (keyId, options) => {
    const { storageRevokeKey } = await import('./commands/storage.js');
    await storageRevokeKey(keyId, options);
  });

storage
  .command('status')
  .description('Show the S3 endpoint, region, addressing style and bucket names (no secrets)')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--json', 'Machine-readable output')
  .action(async (options) => {
    const { storageStatus } = await import('./commands/storage.js');
    await storageStatus(options);
  });

// ── Backups ─────────────────────────────────────────────────

const backup = program
  .command('backup')
  .description('Back up the project (database, auth users, storage, config) and manage its cloud backups');

backup
  .command('create')
  .description('Export the project to a .zip archive and download it')
  .option('-o, --out <file>', 'Where to save the archive (default: <slug>-backup-<timestamp>.zip)')
  .option('--no-wait', 'Start the export job and return at once (fetch it later with backup download)')
  .option('--skip-database', 'Leave the database dump out')
  .option('--skip-auth', 'Leave auth users out')
  .option('--skip-storage', 'Leave storage objects out')
  .option('--skip-config', 'Leave project configuration out')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--timeout <minutes>', 'How long to wait for the export job', '60')
  .option('--json', 'Machine-readable output (best effort: the shape may change between versions)')
  .action(async (options) => {
    const { backupCreate } = await import('./commands/backup.js');
    await backupCreate(options);
  });

backup
  .command('list')
  .description('List the cloud backups kept for the project (daily automatic + manual exports)')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--kind <kind>', 'auto | manual | all', 'all')
  .option('--json', 'Machine-readable output (best effort: the shape may change between versions)')
  .action(async (options) => {
    const { backupList } = await import('./commands/backup.js');
    await backupList(options);
  });

backup
  .command('status <jobId>')
  .description('Show the state of an export job started with backup create')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--json', 'Machine-readable output (best effort: the shape may change between versions)')
  .action(async (jobId, options) => {
    const { backupStatus } = await import('./commands/backup.js');
    await backupStatus(jobId, options);
  });

backup
  .command('download <jobId>')
  .description('Download the archive of a finished export job (kept on the server for 24 hours)')
  .option('-o, --out <file>', 'Where to save the archive (default: the export filename)')
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .action(async (jobId, options) => {
    const { backupDownload } = await import('./commands/backup.js');
    await backupDownload(jobId, options);
  });

program
  .command('restore <target>')
  .description(
    'Restore a project from a local .zip archive or a cloud backup (object key, filename, #n from backup list, latest, latest:auto, latest:manual)',
  )
  .option('-p, --project <id>', 'Project ID (default: the linked project)')
  .option('--new-project <name>', 'Restore into a new project with this name instead of replacing the current one')
  .option('--team <id>', "Team for --new-project (default: the project's team)")
  .option('-y, --yes', 'Skip the confirmation prompt (required when not running in a terminal)')
  .option('--json', 'Machine-readable output (best effort: the shape may change between versions)')
  .action(async (target, options) => {
    const { restoreCommand } = await import('./commands/backup.js');
    await restoreCommand(target, options);
  });

// ── Top-level shortcuts ──────────────────────────────────────

program
  .command('push')
  .description('Shortcut for: basefyio db push')
  .action(async () => {
    const { dbPush } = await import('./commands/db.js');
    await dbPush();
  });

// ── Logs ────────────────────────────────────────────────────

program
  .command('logs')
  .description('Show your last SQL runs on the linked project (up to 50)')
  .option('-n, --tail <lines>', 'How many of the last runs', '50')
  .action(async (options) => {
    const { logsCommand } = await import('./commands/logs.js');
    await logsCommand(options);
  });

// ── Functions ───────────────────────────────────────────────

const fns = program
  .command('functions')
  .alias('fn')
  .description('Create, deploy and call Functions (TypeScript functions that run on the server)');

fns
  .command('new <name>')
  .description('Scaffold basefyio/functions/<name>/index.ts')
  .option('--dir <path>', 'Directory to create instead of basefyio/functions/<name>')
  .option(
    '--template <id>',
    'Start from a template: hello, payment-webhook, push-fcm, push-apns, ai-stream, oauth-exchange, image-thumbnail, scheduled-cleanup, account-deletion, receipt-validation, send-mail',
  )
  .action(async (name, options) => {
    const { functionsNew } = await import('./commands/functions.js');
    await functionsNew(name, options);
  });

fns
  .command('deploy [name]')
  .description('Pack a function directory (with ../_shared) and deploy it as a new version; without a name, deploy every function')
  .option('--auth <mode>', 'Who may call it: key (project key), user (signed-in user) or public')
  .option('--no-verify-jwt', 'Same as --auth public')
  .option('--no-activate', 'Upload and build the version without switching traffic to it')
  .option('--dir <path>', 'Function directory (also an existing supabase/functions/<name>; its verify_jwt is read from supabase/config.toml)')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print the result as JSON')
  .action(async (name, options) => {
    const { functionsDeploy } = await import('./commands/functions.js');
    await functionsDeploy(name, options);
  });

fns
  .command('list')
  .description("List the project's functions")
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (options) => {
    const { functionsList } = await import('./commands/functions.js');
    await functionsList(options);
  });

fns
  .command('delete <name>')
  .description('Delete a function and all its versions')
  .option('--force', 'Do not ask for confirmation')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (name, options) => {
    const { functionsDelete } = await import('./commands/functions.js');
    await functionsDelete(name, options);
  });

fns
  .command('versions <name>')
  .description("List a function's versions")
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, options) => {
    const { functionsVersions } = await import('./commands/functions.js');
    await functionsVersions(name, options);
  });

fns
  .command('rollback <name> <version>')
  .description('Make an earlier (READY) version the active one')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (name, version, options) => {
    const { functionsRollback } = await import('./commands/functions.js');
    await functionsRollback(name, version, options);
  });

fns
  .command('invoke <name>')
  .description("Call a function with the project's anon key (or --key service) from the linked .env")
  .option('--data <json|string>', 'Request body: valid JSON is sent as JSON, anything else as text')
  .option('--method <method>', 'GET, POST, PUT, PATCH or DELETE (default POST)')
  .option('--header <k:v>', 'Extra header; repeatable', (v: string, all: string[] = []) => [...all, v])
  .option('--key <anon|service>', 'Which project key to call with (default anon)')
  .option('--async', 'Queue the call and return at once with an invocation id (202), when the server allows it')
  .option('--json', 'Print status, headers and body as JSON')
  .action(async (name, options) => {
    const { functionsInvoke } = await import('./commands/functions.js');
    await functionsInvoke(name, options);
  });

fns
  .command('logs <name>')
  .description("Show a function's log lines (the last hour unless --since)")
  .option('-f, --follow', 'Keep following new lines (checks every 2 seconds)')
  .option('--tail', 'Same as --follow')
  .option('--level <levels>', 'Only these levels, e.g. warn,error (debug, info, log, warn, error)')
  .option('--search <text>', 'Only lines that contain this text (case-insensitive)')
  .option('--since <time>', 'Start from an ISO time or a duration back from now: 30s, 15m, 2h, 1d')
  .option('--invocation <id>', 'Only the lines of one invocation')
  .option('--limit <n>', 'Lines per request (default 200)')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'One JSON object per line')
  .action(async (name, options) => {
    const { functionsLogs } = await import('./commands/functions.js');
    await functionsLogs(name, options);
  });

fns
  .command('stats <name>')
  .description("A function's calls, errors, p50/p95 duration, cold starts and CPU over a period")
  .option('--range <range>', '1h, 24h, 7d or 14d (default 24h)')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print the totals and the series as JSON')
  .action(async (name, options) => {
    const { functionsStats } = await import('./commands/functions.js');
    await functionsStats(name, options);
  });

fns
  .command('serve [name]')
  .description('Run functions locally with the same engine and wrapper as the platform (needs Deno 2); reloads on change')
  .option('--port <port>', 'Local port (default 54400)')
  .option('--env-file <path>', 'Variables for the functions (default: functions/.env, then each function\'s .env)')
  .option('--dir <path>', 'Functions directory (or one function directory with a name)')
  .option('--no-watch', 'Do not reload when files change')
  .option('--inspect [host:port]', 'Open the V8 inspector for a debugger')
  .option('--timeout <seconds>', 'Wall-clock limit per call (default 150)')
  .option('--memory <mb>', 'Heap limit per function in MB')
  .option('--deno <path>', 'Deno binary (default: deno on PATH, or BASEFYIO_DENO)')
  .action(async (name, options) => {
    const { functionsServe } = await import('./commands/functions-serve.js');
    await functionsServe(name, options);
  });

fns
  .command('download <name>')
  .description("Download a deployed version's source into basefyio/functions/<name> (shared code into ../_shared)")
  .option('--version <n>', 'Version number (default: the active one)')
  .option('--dir <path>', 'Directory to write to instead of functions/<name>')
  .option('--force', 'Overwrite local files that differ')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (name, options) => {
    const { functionsDownload } = await import('./commands/functions.js');
    await functionsDownload(name, options);
  });

const fnSchedule = fns
  .command('schedule')
  .alias('schedules')
  .description('Cron schedules that call a function (five-field cron, in UTC or the schedule\'s --timezone)');

fnSchedule
  .command('list <name>')
  .description("List a function's schedules")
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, options) => {
    const { functionsScheduleList } = await import('./commands/functions.js');
    await functionsScheduleList(name, options);
  });

fnSchedule
  .command('add <name> <cron>')
  .description('Add a schedule, e.g.  basefyio functions schedule add cleanup "0 3 * * *"')
  .option('--payload <json>', 'JSON body sent with each run')
  .option('--timezone <iana>', 'Time zone the cron expression is read in, e.g. Europe/Istanbul (default UTC)')
  .option('--retries <n>', 'Retries after a failed run (5xx, timeout, crash): 0-3, 1, 2 and 4 minutes apart (default 0)')
  .option('--disabled', 'Create it switched off')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, cron, options) => {
    const { functionsScheduleAdd } = await import('./commands/functions.js');
    await functionsScheduleAdd(name, cron, options);
  });

fnSchedule
  .command('update <name> <id>')
  .description('Change a schedule')
  .option('--cron <expr>', 'New cron expression')
  .option('--timezone <iana>', 'New time zone')
  .option('--retries <n>', 'New retry count (0-3)')
  .option('--payload <json>', 'New JSON body')
  .option('--enable', 'Switch it on')
  .option('--disable', 'Switch it off')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, id, options) => {
    const { functionsScheduleUpdate } = await import('./commands/functions.js');
    await functionsScheduleUpdate(name, id, options);
  });

fnSchedule
  .command('run <name> <id>')
  .description('Run a schedule now with its payload (in the background; see logs --follow)')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, id, options) => {
    const { functionsScheduleRun } = await import('./commands/functions.js');
    await functionsScheduleRun(name, id, options);
  });

fnSchedule
  .command('remove <name> <id>')
  .alias('delete')
  .description('Remove a schedule')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (name, id, options) => {
    const { functionsScheduleRemove } = await import('./commands/functions.js');
    await functionsScheduleRemove(name, id, options);
  });

const fnSecrets = fns
  .command('secrets')
  .description('Secrets that functions read from their environment (stored on the server, values never shown)');

fnSecrets
  .command('list')
  .description('List secret names')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (options) => {
    const { functionsSecretsList } = await import('./commands/functions.js');
    await functionsSecretsList(options);
  });

fnSecrets
  .command('set <pairs...>')
  .description('Set secrets: NAME=value [NAME=value ...]')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (pairs, options) => {
    const { functionsSecretsSet } = await import('./commands/functions.js');
    await functionsSecretsSet(pairs, options);
  });

fnSecrets
  .command('unset <name>')
  .description('Remove a secret')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (name, options) => {
    const { functionsSecretsUnset } = await import('./commands/functions.js');
    await functionsSecretsUnset(name, options);
  });

fnSecrets
  .command('import')
  .description('Set every variable of a dotenv file as a function secret')
  .requiredOption('--env-file <path>', 'The dotenv file to read')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (options) => {
    const { functionsSecretsImport } = await import('./commands/functions.js');
    await functionsSecretsImport(options);
  });

fns
  .command('invocation <id>')
  .description('Show the state of an asynchronous call (functions invoke --async)')
  .option('--key <anon|service>', 'Which project key to read it with (default anon)')
  .option('--json', 'Print as JSON')
  .action(async (id, options) => {
    const { functionsInvocation } = await import('./commands/functions-triggers.js');
    await functionsInvocation(id, options);
  });

const fnTriggers = fns
  .command('triggers')
  .alias('trigger')
  .description('Run a function on events: table rows (insert, update, delete), storage objects, auth users');

fnTriggers
  .command('list <name>')
  .description("List a function's triggers")
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, options) => {
    const { triggersList } = await import('./commands/functions-triggers.js');
    await triggersList(name, options);
  });

fnTriggers
  .command('add <name> <source> [target]')
  .description('Add a trigger. source: database <table|schema.table>, storage [bucket], auth')
  .option('--events <list>', 'Comma-separated events (default: all of the source), e.g. insert,update or created or signed_in')
  .option('--max-attempts <n>', 'Deliveries before an event is dead, 1-10 (default 5)')
  .option('--disabled', 'Create it switched off')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, source, target, options) => {
    const { triggersAdd } = await import('./commands/functions-triggers.js');
    await triggersAdd(name, source, target, options);
  });

fnTriggers
  .command('update <name> <id>')
  .description('Change a trigger')
  .option('--events <list>', 'New comma-separated events')
  .option('--max-attempts <n>', 'Deliveries before an event is dead, 1-10')
  .option('--enable', 'Switch it on')
  .option('--disable', 'Switch it off (rows written meanwhile are not captured)')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, id, options) => {
    const { triggersUpdate } = await import('./commands/functions-triggers.js');
    await triggersUpdate(name, id, options);
  });

fnTriggers
  .command('remove <name> <id>')
  .alias('delete')
  .description('Remove a trigger (and its database hook)')
  .option('--project <id>', 'Project id (default: the linked project)')
  .action(async (name, id, options) => {
    const { triggersRemove } = await import('./commands/functions-triggers.js');
    await triggersRemove(name, id, options);
  });

fnTriggers
  .command('events <name> [eventId]')
  .description("List a function's events (newest first), or show one")
  .option('--status <status>', 'pending, running, delivered or dead (failed = dead)')
  .option('--trigger <id>', 'Only the events of one trigger')
  .option('--limit <n>', 'At most this many, 1-200 (default 50)')
  .option('--before <iso>', 'Only events created before this time')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, eventId, options) => {
    const { triggersEvent, triggersEvents } = await import('./commands/functions-triggers.js');
    if (eventId) await triggersEvent(name, eventId, options);
    else await triggersEvents(name, options);
  });

fnTriggers
  .command('retry <name> [eventId]')
  .description('Run a finished event again, or every dead event with --dead')
  .option('--dead', 'Run every dead event of this function again')
  .option('--project <id>', 'Project id (default: the linked project)')
  .option('--json', 'Print as JSON')
  .action(async (name, eventId, options) => {
    const { triggersRetry } = await import('./commands/functions-triggers.js');
    await triggersRetry(name, eventId, options);
  });

// ── Secrets / env ───────────────────────────────────────────

const secrets = program
  .command('secrets')
  .description('Manage local .env variables for the linked project (for function secrets: basefyio functions secrets)');

secrets.command('list')
  .description('List all variables (sensitive values masked)')
  .action(async () => {
    const { listSecrets } = await import('./commands/secrets.js');
    await listSecrets();
  });

secrets.command('set <key> <value>')
  .description('Set or update a variable')
  .action(async (key, value) => {
    const { setSecret } = await import('./commands/secrets.js');
    await setSecret(key, value);
  });

secrets.command('unset <key>')
  .description('Remove a variable')
  .action(async (key) => {
    const { unsetSecret } = await import('./commands/secrets.js');
    await unsetSecret(key);
  });

// Name of the sub-command the user invoked (argv[2]); used to skip the update
// machinery for login/logout/upgrade and for flag-only invocations.
const invokedCommand = process.argv[2];

async function main() {
  // Opt-in auto-update: if enabled and a newer version is already cached, this
  // installs it and re-execs the original command (never returns in that case).
  const { maybeAutoUpdate, finalizeUpdateCheck } = await import('./lib/update-check.js');
  await maybeAutoUpdate(pkg.version, invokedCommand);

  await program.parseAsync();

  // After the command's output: refresh the daily version cache and nudge if
  // a newer version is available. Best-effort — never let it throw.
  try {
    await finalizeUpdateCheck(pkg.version, invokedCommand);
  } catch {
    /* notifier is non-essential */
  }

  // Ensure the process exits even when axios HTTP keep-alive connections
  // are still open (they hold the event loop alive indefinitely).
  setImmediate(() => process.exit(0));
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
