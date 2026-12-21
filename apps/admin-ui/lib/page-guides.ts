// Page guides for the AI side panel: what each dashboard page is for, what is on it, tips, and a
// longer explanation. Pure data plus a resolver, so it is tested without a browser. Every sentence
// describes what the page's code really does; keep it that way when a page changes.
import { sectionTitle } from '@/lib/section-title';

/** Icon names; components/page-guide.tsx maps them to the sidebar's Lucide icons. */
export type PageGuideIcon =
  | 'overview'
  | 'projects'
  | 'project'
  | 'tables'
  | 'sql'
  | 'database'
  | 'advisors'
  | 'storage'
  | 'auth'
  | 'api'
  | 'realtime'
  | 'connect'
  | 'backup'
  | 'branches'
  | 'integrations'
  | 'flows'
  | 'functions'
  | 'embeddings'
  | 'settings'
  | 'logs'
  | 'team'
  | 'usage'
  | 'billing'
  | 'account'
  | 'tokens'
  | 'mcp'
  | 'feedback'
  | 'changelog'
  | 'blueprints'
  | 'organization'
  | 'admin'
  | 'page';

export interface PageGuide {
  /** Stable id, used as a React key and in tests. */
  id: string;
  /** Route patterns; `[name]` matches one address segment. */
  patterns: string[];
  /** Where the page sits (shown above the title). */
  section: string;
  title: string;
  icon: PageGuideIcon;
  /** One sentence: what the page is for. */
  summary: string;
  /** "What's on this page": 3 to 6 short lines. */
  items: string[];
  /** 2 to 4 short tips. */
  tips: string[];
  /** 2 to 4 short paragraphs: what the page is for, who uses it, what happens when you act. */
  details: string[];
}

export const PAGE_GUIDES: PageGuide[] = [
  // ── Workspace ──────────────────────────────────────────────────────────────
  {
    id: 'overview',
    patterns: ['/dashboard'],
    section: 'Workspace',
    title: 'Overview',
    icon: 'overview',
    summary: 'A summary of your projects and team activity, with shortcuts to the places that need attention.',
    items: [
      'Totals for projects, active projects, team members and projects created this month',
      'Project Creation chart for the last 6 months and a By Status chart',
      'Recent Projects, ordered by last update',
      'A search box that finds projects across all your teams',
      'New Project and Sheet to App buttons',
    ],
    tips: [
      'Every stat card is a link: open it to see the matching projects.',
      'Click a bar in the By Status chart to open the project list filtered to that status.',
      'Use the team menu to switch between one team and all of them.',
    ],
    details: [
      'Overview is the first page after sign-in. It answers two questions quickly: how many projects you have and in which state, and what changed recently.',
      'The numbers follow the team chosen in the menu at the top of the page. With "All" selected they add up every team you belong to.',
      'Nothing on this page changes data. New Project opens the project creation dialog; everything else navigates to the page that holds the details.',
    ],
  },
  {
    id: 'projects',
    patterns: ['/dashboard/projects'],
    section: 'Workspace',
    title: 'Projects',
    icon: 'projects',
    summary: 'Every project of the selected team, with folders, tags, bulk actions, the trash and deactivated projects.',
    items: [
      'Grid or list of projects with search, sort and a "Created by me" filter',
      'Folders and tags in the left sidebar; drag a project onto one to file it',
      'Per-project actions: rename, move to a folder or team, deactivate, delete',
      'Bulk actions for selected projects',
      'Trash: deleted projects, kept for 24 hours before they are removed for good',
      'Deactivated: projects that are switched off, with all data kept',
    ],
    tips: [
      'A deleted project can be restored from Trash within 24 hours.',
      'Deactivating is reversible and deletes nothing; requests answer 423 until you activate the project again.',
      'Sort by DB size to find the projects that use the most space.',
    ],
    details: [
      'This is where you organise and manage projects as a whole. Work inside a project (tables, storage, auth) happens on the project pages that open when you select one.',
      'Deleting moves a project to Trash. It stops answering at once and is permanently removed after 24 hours together with its database and sign-in settings. Only the team owner, an admin or the project creator can restore it or delete it forever.',
      'Deactivating stops a project from answering requests and closes sign-in, while every byte of data stays. Activate it again here or from its status badge.',
    ],
  },
  {
    id: 'blueprints',
    patterns: ['/dashboard/blueprints'],
    section: 'Workspace',
    title: 'Sheet to App',
    icon: 'blueprints',
    summary: 'Turn an Excel or CSV file into real database tables for a project.',
    items: [
      'New from Excel: upload an .xlsx, .xls or .csv file',
      'Starter template: a sample workbook to fill in',
      'A list of your blueprints with their status',
    ],
    tips: [
      'Each sheet needs a header row followed by data.',
      'Open a blueprint to review the data model before any table is created.',
    ],
    details: [
      'A blueprint is the data model read from a spreadsheet: tables and columns taken from its sheets and header rows. Uploading a file and pressing Analyze creates a draft; nothing is written to a database yet.',
      'Tables are created only when you open the blueprint, approve it and press Generate tables for a project you choose.',
    ],
  },
  {
    id: 'blueprint',
    patterns: ['/dashboard/blueprints/[id]'],
    section: 'Sheet to App',
    title: 'Blueprint',
    icon: 'blueprints',
    summary: 'Review the data model read from your spreadsheet and generate its tables in a project.',
    items: [
      'Data model: the tables and columns with their types',
      'Edit to change the draft model',
      'Approve, then pick a target project and Generate tables',
      'Sync from Excel to read an updated file',
      'Schema migrations: plan and apply changes to generated tables',
    ],
    tips: [
      'Tick "Import the rows too" to load the spreadsheet data along with the tables.',
      'Existing tables with the same name are left as they are.',
      'Deleting a blueprint does not remove tables it generated.',
    ],
    details: [
      'This page turns a reviewed spreadsheet model into tables in the selected project database. Generate tables only creates what is missing; it never overwrites a table that already exists.',
      'When the spreadsheet changes, Sync from Excel reads it again and Plan changes shows the difference. A plan that would drop data asks for an extra confirmation before it is applied.',
    ],
  },
  {
    id: 'changelog',
    patterns: ['/dashboard/changelog'],
    section: 'Workspace',
    title: "What's new",
    icon: 'changelog',
    summary: 'Latest updates, new features and fixes to basefyio, newest first.',
    items: [
      'Entries grouped by month',
      'A badge per entry: New feature, Bug fix, Improvement or Breaking change',
      'A link to the full notes of each release',
    ],
    tips: [
      'Look for the Breaking change badge before you update an integration.',
      'Open an entry for the full notes and links to older and newer releases.',
    ],
    details: [
      'The changelog lists what changed in the platform and when. It is read-only and the same for every user.',
      'Use it to find out whether a fix you waited for has shipped, or what a new screen in the dashboard does.',
    ],
  },
  {
    id: 'changelog-entry',
    patterns: ['/dashboard/changelog/[slug]'],
    section: "What's new",
    title: 'Release notes',
    icon: 'changelog',
    summary: 'The full notes of one release: what changed and why it matters.',
    items: [
      'The kind of change, its date and a short summary',
      'The detailed notes',
      'Links to the older and newer entries',
    ],
    tips: [
      'Use "All updates" to go back to the full list.',
      'The Older and Newer links walk through releases one by one.',
    ],
    details: [
      'Each release note explains a change in more depth than the list. It is read-only.',
      'Breaking changes are marked, so you can check your integrations before relying on the new behaviour.',
    ],
  },

  // ── Project ────────────────────────────────────────────────────────────────
  {
    id: 'project-overview',
    patterns: ['/dashboard/projects/[id]'],
    section: 'Project',
    title: 'Project overview',
    icon: 'project',
    summary: "The state of this project at a glance: status, resources, keys and the latest activity.",
    items: [
      'Status badge to activate, deactivate or delete the project',
      'Last backup, last import, linked integrations and a data snapshot',
      'Resources: plan, region, compute, database size and file storage',
      'Database host, auth realm and anon key, each with a copy button',
      'Advisor suggestions for the next useful step',
    ],
    tips: [
      'Click the project name to rename it.',
      'The anon key is safe in client code; keep the service key on servers only.',
      'Connected GitHub and Vercel add recent commits and deployments here.',
    ],
    details: [
      'The overview is the home page of a project. Use it to confirm the project is active, see how much of its plan it uses, and copy the values an app needs to connect.',
      'Changing the status takes effect at once. Deactivated projects answer 423 for the API, sign-in, storage and realtime until someone activates them; nothing is deleted. Delete moves the project to the trash after you type its name.',
      'The sidebar on the left leads to every tool of the project: data, SQL, storage, auth, functions and settings.',
    ],
  },
  {
    id: 'project-tables',
    patterns: ['/dashboard/projects/[id]/tables', '/dashboard/projects/[id]/collections', '/dashboard/projects/[id]/data'],
    section: 'Project',
    title: 'Data',
    icon: 'tables',
    summary: 'Browse and edit the tables, collections and entities of this project without writing SQL.',
    items: [
      'A sidebar of SQL tables, JSON collections and entities, with search and filters',
      'Create New: a SQL table, a NoSQL collection or an entity',
      'A data grid to add, edit and delete rows',
      'Import Data from CSV, XLSX or JSON, and Export to CSV or JSON',
      'Column editing, foreign keys and a link to the table\'s row-level security policies',
    ],
    tips: [
      'Double-click a cell or press Enter to edit it.',
      'A table needs a primary key before its rows can be edited here.',
      'Turn on row-level security when you create a table that apps read directly.',
    ],
    details: [
      'Data is the visual editor for everything stored in the project database. SQL tables have typed columns; collections hold schema-flexible JSON documents.',
      'Every change is written to the live database right away. Deleting rows or a table cannot be undone, so a table with rows asks you to type its name first.',
      'For bulk changes or queries across tables, use the SQL editor. Imports let you map file columns to table columns and choose what happens to duplicate rows.',
    ],
  },
  {
    id: 'project-sql',
    patterns: ['/dashboard/projects/[id]/sql'],
    section: 'Project',
    title: 'SQL editor',
    icon: 'sql',
    summary: 'Write and run SQL against this project database and work with the results.',
    items: [
      'An editor with several tabs, formatting and an option to open a .sql file',
      'Run, with an option to run statements separately and continue past errors',
      'Saved queries, shared with everyone on the project, and a history',
      'Results with paging, copy as Markdown or JSON, and CSV or Excel download',
      'Errors that point to the line and column',
    ],
    tips: [
      'Press Esc to cancel a query that runs too long.',
      'Opening a .sql file loads it into the editor; it does not run it.',
      'On document projects this page is called Query and also accepts JS queries.',
    ],
    details: [
      'The SQL editor talks to the project database directly. It is the place for schema changes, reports and one-off fixes.',
      'Statements run as soon as you press Run. Writes and schema changes take effect at once, so review a statement before you run it on production data.',
      'Queries you save are visible to everyone on the project, which makes them a simple way to share reports with your team.',
    ],
  },
  {
    id: 'project-database',
    patterns: ['/dashboard/projects/[id]/database'],
    section: 'Project',
    title: 'Database',
    icon: 'database',
    summary: 'Inspect and manage the structure of the project database: indexes, triggers, functions, extensions, policies and roles.',
    items: [
      'Schemas, Columns and Enums, read-only',
      'Indexes, Triggers and Database functions, each with a create action',
      'Extensions you can turn on or off, and a one-click set of recommended ones',
      'Policies: row-level security per table, with templates and a preview of the SQL',
      'Roles: database roles and API roles',
    ],
    tips: [
      'Database functions can be called over the API at /rpc/<name>.',
      'Check the SQL preview before you create a policy.',
      'Disabling an extension can break objects that depend on it.',
    ],
    details: [
      'This page shows how the database is built, beyond the rows in your tables. Developers use it to add indexes for speed, write triggers and functions, and control who may read or write which rows.',
      'Changes run against the live database. Dropping a trigger or function and disabling an extension ask for confirmation first. Saving an edited policy replaces it in a single transaction.',
    ],
  },
  {
    id: 'project-advisors',
    patterns: ['/dashboard/projects/[id]/advisors'],
    section: 'Project',
    title: 'Advisors',
    icon: 'advisors',
    summary: 'Security and performance checks of your database schema, each with a fix you can review.',
    items: [
      'Findings grouped under Security and Performance, by severity',
      'A suggested fix in SQL for each finding, to copy or apply',
      'Slow queries: average, maximum and total time per statement',
    ],
    tips: [
      'Read the suggested SQL before pressing Apply fix; it runs in the project database.',
      'Refresh after a schema change to see the findings update.',
      'Advisors check relational databases; document projects do not show findings.',
    ],
    details: [
      'Advisors read the database catalog and point out problems such as tables without row-level security or missing indexes. The scan itself only reads; it never changes anything.',
      'Apply fix asks for confirmation and then runs the fix statement against the project database. The slow queries list helps you find statements worth an index or a rewrite.',
    ],
  },
  {
    id: 'project-storage',
    patterns: ['/dashboard/projects/[id]/storage'],
    section: 'Project',
    title: 'Storage',
    icon: 'storage',
    summary: 'Store and serve files for this project in buckets, with access rules and upload limits.',
    items: [
      'Buckets with their access, upload limits, object count and size',
      'New bucket: public or private, with an access rule for private buckets',
      'A file browser to upload files and folders, preview, copy links and download',
      'Bucket settings: access control, upload limits and deletion',
    ],
    tips: [
      'Private buckets with "Owner only" are the safest default for user files.',
      'Set a maximum file size and allowed file types to refuse unwanted uploads.',
      'A public bucket lets anyone with a file URL read every file in it.',
    ],
    details: [
      'Storage holds files such as images, documents and exports. Apps upload and read them through the API; this page lets you manage them by hand.',
      'Making a bucket public and deleting a bucket both ask for confirmation. Deleting removes every file in the bucket and cannot be undone.',
      'Uploads larger than the bucket limit are refused. When a file name already exists, you choose to rename, skip or replace.',
    ],
  },
  {
    id: 'project-auth',
    patterns: ['/dashboard/projects/[id]/auth'],
    section: 'Project',
    title: 'Authentication',
    icon: 'auth',
    summary: 'The users of your app and how they sign in: providers, policies, sessions and emails.',
    items: [
      'Users: add, edit, reset passwords and delete',
      'Sessions and MFA: revoke sessions and reset second factors',
      'Policies: brute-force protection, refresh tokens and password rules',
      'Settings: self-signup, anonymous sign-in, email verification, passkeys and bot protection',
      'Providers: Google, Microsoft, Apple, GitHub and more, with redirect URLs',
      'Email: the sending provider and the email templates',
    ],
    tips: [
      'Add every address your app returns to after sign-in under Redirect URLs.',
      'Copy the callback URL shown for a provider into that provider\'s console.',
      'Press Save Settings after changing anything on the Settings tab.',
    ],
    details: [
      'This page manages the people who sign in to the app you build on this project, not the members of your basefyio team.',
      'Changes apply to the live sign-in service. Deleting a user or resetting their MFA takes effect immediately; a reset user must enrol a second factor again.',
      'The endpoints for signing up and signing in are shown at the top, so a developer can wire a client quickly.',
    ],
  },
  {
    id: 'project-api',
    patterns: ['/dashboard/projects/[id]/api-explorer'],
    section: 'Project',
    title: 'REST API',
    icon: 'api',
    summary: "A reference for this project's REST endpoints, with ready-to-copy requests for each table.",
    items: [
      'A table picker and the base URL',
      'Read, insert, update and delete examples for the chosen table',
      'Copyable fetch and curl commands',
      'A filter reference: comparisons, paging, sorting and column selection',
    ],
    tips: [
      'Use the anon key in browser code; the service key bypasses row-level security.',
      'Update and delete need at least one filter, so a request cannot change a whole table by accident.',
    ],
    details: [
      'The explorer is documentation built from your own schema. It sends no requests itself; copy a command and run it in your code or terminal.',
      'The examples that write data use the service key so they work out of the box. Replace it with the anon key and a signed-in user in client apps so your policies apply.',
    ],
  },
  {
    id: 'project-realtime',
    patterns: ['/dashboard/projects/[id]/realtime'],
    section: 'Project',
    title: 'Realtime',
    icon: 'realtime',
    summary: 'Broadcast inserts, updates and deletes to subscribed clients, and watch the events live.',
    items: [
      'Per-table switches, plus Turn on all and Turn off all',
      'Channel access rules for broadcast channels',
      'Event source: the API or the database log',
      'A live events inspector with pause and resume',
      'The limits that apply to this project',
    ],
    tips: [
      'Turn on row-level security before you enable realtime on a table with private data.',
      'With the API as event source, raw SQL is broadcast only when a single INSERT, UPDATE or DELETE ends in RETURNING, and writes from outside the platform are not; the database log source includes them.',
      'Handle events idempotently: delivery is best effort.',
    ],
    details: [
      'Realtime lets apps react to data changes without polling. Clients subscribe to a table and receive each change as it happens.',
      'Turning a table on starts broadcasting at once. Without row-level security, full rows go to every holder of a project API key, which the page warns about.',
    ],
  },
  {
    id: 'project-connect',
    patterns: ['/dashboard/projects/[id]/connect'],
    section: 'Project',
    title: 'Connection',
    icon: 'connect',
    summary: 'Everything an app or a database tool needs to connect to this project.',
    items: [
      'Environment variables as ENV or JSON, with framework snippets',
      'An AI prompt for a quick connect, with secrets left as placeholders',
      'Pooler and direct connection details for database tools',
      'Reset database password',
      'A read-only role for BI tools and extra database roles',
    ],
    tips: [
      'Use DATABASE_URL (pooled) in the app and DIRECT_URL for migrations.',
      'Resetting the database password breaks apps that still use the old one.',
      'The read-only role can read every row, including rows protected by row-level security.',
    ],
    details: [
      'Connection collects the URLs, keys and credentials of the project in one place. Copy them into your app, an ORM, or tools such as psql, DBeaver or TablePlus.',
      'The database password is hidden unless you have the permission to see it.',
    ],
  },
  {
    id: 'project-backup',
    patterns: ['/dashboard/projects/[id]/backup', '/dashboard/projects/[id]/export'],
    section: 'Project',
    title: 'Backup & Export',
    icon: 'backup',
    summary: 'Recover the database to an earlier moment, check backups, and download a full copy of the project.',
    items: [
      'Point-in-time recovery to any moment in the retention window',
      'Backup health, with a restore check you can run now',
      'Export: database, auth users, storage files and project config in one archive',
      'Cloud backups to download, delete or restore',
    ],
    tips: [
      'A copy of the current database is saved before a recovery or an overwrite restore.',
      'Restore as a new project to inspect old data without touching the live project.',
      'Run Verify now after big changes to confirm the newest backup restores.',
    ],
    details: [
      'This page protects the project against mistakes and data loss. Point-in-time recovery rewinds the database to the instant you choose after you type RESTORE to confirm.',
      'Verify now restores the newest backup into a throwaway database, compares the tables and drops the copy; your project is not touched.',
      'Restoring over the current project asks for the project name. Restoring as a new project counts against your plan\'s project limit.',
    ],
  },
  {
    id: 'project-branches',
    patterns: ['/dashboard/projects/[id]/branches'],
    section: 'Project',
    title: 'Branches',
    icon: 'branches',
    summary: 'Preview branches: separate copies of this project to try changes safely.',
    items: [
      'New branch: copy the schema only, or the schema and the data',
      'A list of branches with their status',
      'Compare, reset or delete a branch',
    ],
    tips: [
      'Auth users, storage files, flows and realtime settings are not copied.',
      'Resetting or deleting a branch moves it to the trash for 24 hours.',
      'Branches are available for PostgreSQL projects and are one level deep.',
    ],
    details: [
      'A branch is a separate project with its own database, sign-in and API keys, created from this one. The parent project is never touched.',
      'Use a branch to test a migration or a new feature on realistic data, then apply the same change to the parent when it works.',
    ],
  },
  {
    id: 'project-integrations',
    patterns: ['/dashboard/projects/[id]/integrations'],
    section: 'Project',
    title: 'Integrations',
    icon: 'integrations',
    summary: 'Link this project to a GitHub repository, a Vercel project or a Buildfyio project.',
    items: [
      'GitHub: connect a repository and branch',
      'Vercel: connect a project and see its deployments',
      'Buildfyio: pick a workspace and project',
      'Sync Variables: push the project URL, keys and database URLs to the linked service',
    ],
    tips: [
      'Team connections are made once under Team > Integrations; projects reuse them.',
      'Sensitive values are stored as encrypted variables on the linked service.',
    ],
    details: [
      'Integrations save you from copying keys by hand. Once a service is linked, Sync Variables writes the values your app needs into its environment.',
      'If the team connection is missing or expired, the card links to the team settings where it is made.',
    ],
  },
  {
    id: 'project-flows',
    patterns: ['/dashboard/projects/[id]/flows'],
    section: 'Project',
    title: 'Flows',
    icon: 'flows',
    summary: 'Automate work with a trigger and a list of actions that run in order.',
    items: [
      'New flow: a name, a trigger and one or more actions',
      'Triggers: manual, a signed webhook, or a schedule in UTC',
      'Actions: write a log line, send an HTTP request, or run a read-only SQL query',
      'Run, Run with input, enable or disable, and recent runs with step details',
    ],
    tips: [
      'Store the webhook secret when it is shown; it is shown only once.',
      'Use {{input.id}} style placeholders to pass input values into actions.',
    ],
    details: [
      'Flows handle small automations without deploying code: call another service on a schedule, or react to a webhook.',
      'Each run is recorded with its steps, so you can see which action failed and why. Rotating the webhook secret makes callers with the old secret fail.',
    ],
  },
  {
    id: 'project-functions',
    patterns: ['/dashboard/projects/[id]/functions'],
    section: 'Project',
    title: 'Functions',
    icon: 'functions',
    summary: "Server-side TypeScript that runs on demand at your project's own address.",
    items: [
      'A list of functions with status, access and active version',
      'New function from a template, deployed as its first version',
      'Create in the editor, or deploy from the CLI',
    ],
    tips: [
      'A function name is part of its address and cannot be changed later.',
      'Start from a template such as a payment webhook or a scheduled clean-up.',
      'If Functions is off for the project, turn it on under Settings.',
    ],
    details: [
      'Functions run your own backend code next to the project: webhooks, integrations with other services, scheduled jobs and logic that must not run in the browser.',
      'Creating a function deploys the chosen template right away, so it can be called at its address as soon as that deploy finishes. Open a function to edit its code, test it and read its logs.',
    ],
  },
  {
    id: 'project-function',
    patterns: ['/dashboard/projects/[id]/functions/[slug]'],
    section: 'Functions',
    title: 'Function',
    icon: 'functions',
    summary: 'Edit, deploy, test and observe one function.',
    items: [
      'Overview: address, who may call it, deployment and usage',
      'Code: edit files and deploy a new version',
      'Test: send a real request to the live address',
      'Invocations, Logs and Metrics',
      'Versions, Schedules, Triggers and Secrets',
    ],
    tips: [
      'A test request is a real call and counts as an invocation.',
      'Roll back to an earlier version from Versions if a deploy misbehaves.',
      'Keep API keys in Secrets, never in the code.',
    ],
    details: [
      'This page covers the whole life of a function. Deploy builds the code and, if you leave the option ticked, makes it the active version once the build succeeds.',
      'Access decides who may call it: requests with a project key, signed-in users, or anyone. While the function is disabled, every call is refused.',
      'Deleting a function asks for its name and removes all versions and history.',
    ],
  },
  {
    id: 'project-embeddings',
    patterns: ['/dashboard/projects/[id]/embeddings'],
    section: 'Project',
    title: 'AI / Embeddings',
    icon: 'embeddings',
    summary: 'Vector search on the project database for semantic search, RAG and other AI features.',
    items: [
      'Enable vector search for the project',
      'Embedding provider, model and API key',
      'An API reference for storing and searching embeddings',
      'A quick start and an explanation of where your data goes',
    ],
    tips: [
      'Your own provider key works on every plan.',
      'Changing the model offers to re-embed the vectors you already stored.',
    ],
    details: [
      'Turning vector search on prepares the database to store embeddings and search them by meaning. Turning it off rejects new requests but keeps the stored embeddings.',
      'Apps send text to the embeddings endpoints; the chosen provider turns it into vectors that are stored in your project database.',
    ],
  },
  {
    id: 'project-logs',
    patterns: ['/dashboard/projects/[id]/logs'],
    section: 'Project',
    title: 'Project logs',
    icon: 'logs',
    summary: 'A timeline of actions on this project: edits, SQL, imports, auth settings and more.',
    items: [
      'An activity list that updates live',
      'Search, an event type filter and a date range',
      'Export CSV',
    ],
    tips: [
      'Filter by type to answer "who changed this table?" quickly.',
      'An export holds up to 500 events per request; narrow the dates for more.',
    ],
    details: [
      'Project logs record what people and tools did on the project, so a team can trace a change back to its author and time.',
      'The list is read-only. New events appear at the top while you are on the first page.',
    ],
  },
  {
    id: 'project-settings',
    patterns: ['/dashboard/projects/[id]/settings'],
    section: 'Project',
    title: 'Project settings',
    icon: 'settings',
    summary: 'The name, data access, network rules, domains and lifecycle of this project.',
    items: [
      'General: name, description, folder and tags',
      'Data access: the Data API and defaults for new tables',
      'Network access, database TLS and custom domains',
      'Functions on or off, and the AI assistant provider',
      'Inactivity: pause the project when idle',
      'Danger zone: deactivate or delete the project',
    ],
    tips: [
      'Turning the Data API off makes apps get 403 until it is on again.',
      'Data access defaults apply to tables created from now on.',
      'A paused project keeps its data and wakes with one click.',
    ],
    details: [
      'Settings hold the choices that affect the whole project. Most take effect as soon as you save them.',
      'Deactivate frees a plan slot and deletes nothing. Delete moves the project to the trash, from which it is removed for good after the retention period.',
    ],
  },

  // ── Team and organization ─────────────────────────────────────────────────
  {
    id: 'team',
    patterns: ['/dashboard/team', '/dashboard/org/[publicId]/members'],
    section: 'Team',
    title: 'Members & roles',
    icon: 'team',
    summary: 'Who is in your team, what each role may do, and the connections the team shares.',
    items: [
      'Members with their roles, and invites waiting for an answer',
      'Invite a member by email, up to the limit of your plan',
      'Role permissions for owners, admins and members',
      'Team integrations: GitHub, Vercel and Buildfyio',
      'Rename, leave or delete the team',
    ],
    tips: [
      'Transferring ownership makes you a regular member.',
      'A team can be deleted only when it has no projects.',
      'Connect GitHub or Vercel here once; every project can then use it.',
    ],
    details: [
      'This page decides who can work on your projects and what they may change. The owner sets what admins and members may do in Role permissions.',
      'Invitations are sent by email and stay valid for a limited time; you can send a reminder or cancel one. Removing a member ends their access to the team\'s projects.',
    ],
  },
  {
    id: 'usage',
    patterns: ['/dashboard/usage'],
    section: 'Team',
    title: 'Usage',
    icon: 'usage',
    summary: "How much of your plan's limits the team uses right now.",
    items: [
      'Projects, team members, storage and database size',
      'API requests and bandwidth this month',
      'Monthly active users',
      'Functions usage',
    ],
    tips: [
      'Database size is measured every hour and file storage every 6 hours.',
      'Sizes use binary units: 1 GB is 1,073,741,824 bytes.',
      'Upgrade from this page when a meter nears its limit.',
    ],
    details: [
      'Usage shows each limit of the plan next to the current value, so you can see a limit coming before it blocks anything.',
      'Each meter says whether going over its limit only warns or is enforced. Requests, bandwidth and monthly active users update continuously.',
    ],
  },
  {
    id: 'billing',
    patterns: ['/dashboard/billing', '/dashboard/org/[publicId]/billing'],
    section: 'Team',
    title: 'Billing',
    icon: 'billing',
    summary: 'Your subscription, payment methods, billing details and invoices.',
    items: [
      'Current plan, with cancel or resume',
      'Payment methods: add a card and choose the default',
      'Billing details for invoices, including tax ID',
      'Available plans and upgrades',
      'Invoices to pay, download or inspect',
    ],
    tips: [
      'An upgrade shows the prorated amount due today before you confirm.',
      'Students and teachers can apply for the education discount.',
      'Only the team owner can change payment or billing settings.',
    ],
    details: [
      'Billing is where the team owner manages what the team pays. Other members can view it but not change it.',
      'Before an upgrade you see the amount due today. Moving to the Free plan walks you through the steps first and deletes nothing for you.',
      'If a payment fails, a banner shows the retry state and a Pay now button.',
    ],
  },
  {
    id: 'org-new',
    patterns: ['/dashboard/org/new'],
    section: 'Organization',
    title: 'New organization',
    icon: 'organization',
    summary: 'Create a separate space with its own projects, members, roles and plan.',
    items: [
      'Name: 2 to 60 characters',
      'Type: company, startup, agency, education and more',
      'Plan: Free, or a paid plan through checkout',
    ],
    tips: [
      'You can rename the organization later; its address never changes.',
      'The type is only a label and locks nothing.',
    ],
    details: [
      'An organization keeps projects, people and billing apart from your other work, for example one per client or company.',
      'A paid plan applies once the checkout payment succeeds; the Free plan creates the organization at once.',
    ],
  },
  {
    id: 'org',
    patterns: ['/dashboard/org/[publicId]'],
    section: 'Organization',
    title: 'Organization',
    icon: 'organization',
    summary: 'A summary of this organization: projects, members, pending invites and plan.',
    items: [
      'Cards for projects, members, pending invites and the plan',
      'Tabs for Projects, Members, Billing and Settings',
      'Shortcuts to open projects and invite a member',
    ],
    tips: [
      'Opening an organization makes it the active one in the dashboard.',
      'Each card links to the page with the details.',
    ],
    details: [
      'The organization overview is the starting point for everything that belongs to one organization.',
      'It only reads data; the tabs above lead to the pages where you make changes.',
    ],
  },
  {
    id: 'org-projects',
    patterns: ['/dashboard/org/[publicId]/projects'],
    section: 'Organization',
    title: 'Organization projects',
    icon: 'projects',
    summary: 'All projects of this organization with their status and database type.',
    items: [
      'Project name and address',
      'Status of each project',
      'Database type and creation date',
    ],
    tips: [
      'Select a project to open it.',
      'Use the Projects page for folders, tags and bulk actions.',
    ],
    details: [
      'This table is a quick inventory of the organization\'s projects. It is read-only.',
      'Creating, moving and deleting projects happens on the Projects page and in each project\'s settings.',
    ],
  },
  {
    id: 'org-settings',
    patterns: ['/dashboard/org/[publicId]/settings'],
    section: 'Organization',
    title: 'Organization settings',
    icon: 'settings',
    summary: "This organization's profile, permanent address and deletion.",
    items: [
      'Profile: name, type, description, website and logo',
      'The permanent address, with a copy button',
      'Delete organization, for the owner',
    ],
    tips: [
      'Only an owner or an admin can change the profile.',
      'Move or delete every project before you delete the organization.',
    ],
    details: [
      'Settings describe the organization to its members. The address stays the same even when the name changes, so links keep working.',
      'Deleting an organization removes everyone\'s access and cannot be undone. A personal organization cannot be deleted.',
    ],
  },

  // ── Account ────────────────────────────────────────────────────────────────
  {
    id: 'account',
    patterns: ['/dashboard/account', '/dashboard/profile'],
    section: 'Account',
    title: 'Account',
    icon: 'account',
    summary: 'Your personal details, notifications, password and sessions.',
    items: [
      'Account information: photo, name and email',
      'Email notifications: sign-in emails, invitations and product news',
      'Browser notifications for security alerts',
      'Guided tours: start automatically or show again',
      'Password and sessions',
    ],
    tips: [
      'Choose "New device or browser only" for sign-in emails to stay informed without noise.',
      'Sign out of all devices ends every session, including the CLI.',
      'If you sign in with an external provider, manage your password there.',
    ],
    details: [
      'Account settings belong to you, not to a team: they follow you to every team and project.',
      'Changing your password signs out your other devices. Signing out of all devices also ends the session in this tab.',
    ],
  },
  {
    id: 'api-tokens',
    patterns: ['/dashboard/account/api-tokens'],
    section: 'Account',
    title: 'API Tokens',
    icon: 'tokens',
    summary: 'Scoped tokens that let your agents and scripts drive your account and projects over the API.',
    items: [
      'Your tokens with their permissions, last use and expiry',
      'Create Token',
      'Edit, roll the secret or revoke a token',
      'Filters for active and revoked or expired tokens',
    ],
    tips: [
      'A token secret is shown only once; store it right away.',
      'Give each agent its own token with only the permissions it needs.',
      'Revoking is permanent and stops every agent using the token at once.',
    ],
    details: [
      'API tokens act on your behalf, so treat them like passwords. Each token is limited to the scopes you choose and, optionally, to one organization.',
      'Rolling a secret replaces it and the old secret stops working immediately. Set an expiry date for tokens that are only needed for a while.',
    ],
  },
  {
    id: 'api-token-edit',
    patterns: ['/dashboard/account/api-tokens/new', '/dashboard/account/api-tokens/[id]/edit'],
    section: 'API Tokens',
    title: 'API token',
    icon: 'tokens',
    summary: 'Choose a name, the organizations, the permissions and the expiry of a token.',
    items: [
      'Token name',
      'Organization: one, or all of yours',
      'Permissions, with a read-only MCP preset',
      'Optional expiry date',
    ],
    tips: [
      'Leave the expiry empty only for tokens you will rotate yourself.',
      'Editing a token keeps its secret.',
    ],
    details: [
      'A token can do only what its scopes allow. Pick the smallest set that does the job.',
      'After you create a token, its secret is shown once. Copy it into your agent or script before you leave the page.',
    ],
  },
  {
    id: 'mcp',
    patterns: ['/dashboard/account/mcp'],
    section: 'Account',
    title: 'MCP',
    icon: 'mcp',
    summary: 'Connect an AI agent such as Claude Code or Cursor to your basefyio projects.',
    items: [
      'Step 1: create an agent token, read only or read and write',
      'Step 2: copy a prompt to paste into your agent',
      'Ready-made configuration for .env, Claude Code and other clients',
    ],
    tips: [
      'Start with a read-only token; it cannot change anything.',
      'Save the token as BASEFYIO_MCP_TOKEN; it is shown only once.',
      'Manage or revoke the token later under API Tokens.',
    ],
    details: [
      'MCP is a standard way for AI agents to use tools. With a token from this page your agent can read your projects and, with read and write access, also change data and run SQL that writes.',
      'The agent acts with the permissions of its token. Revoke the token under API Tokens to cut its access at once.',
    ],
  },
  {
    id: 'feedbacks',
    patterns: ['/dashboard/feedbacks'],
    section: 'Account',
    title: 'Your Feedbacks',
    icon: 'feedback',
    summary: 'The issues and ideas you sent, their status and the conversation with the developers.',
    items: [
      'Your feedback items with their status',
      'Search and filters by status',
      'The developer action on each item',
      'Comments, with pasted screenshots',
      'Edit or delete your own items',
    ],
    tips: [
      'Send new feedback from the feedback button in the header.',
      'Reply in the comments if a fix does not solve your problem.',
    ],
    details: [
      'Every issue or idea you report is tracked here from Open through In Progress to Done or Closed.',
      'Comments reach the developers working on the item. Open the developer action line to see the full history of an item.',
    ],
  },

  // ── Platform administration ────────────────────────────────────────────────
  {
    id: 'admin',
    patterns: ['/dashboard/admin'],
    section: 'Platform',
    title: 'Admin',
    icon: 'admin',
    summary: 'Platform administration for authorised staff: users, plans, organizations, alerts and reports.',
    items: [
      'Users: roles, packages, status and password resets',
      'Permissions: what each role may do in this area',
      'Pricing Plans and Organizations',
      'Root Alerts and Audit Logs',
      'Search Console, Analytics and Stripe reports',
      'Infrastructure Costs and Email Reports',
    ],
    tips: [
      'Each tab has its own address, so a link opens the same tab.',
      'Tabs appear only for the permissions your role has.',
    ],
    details: [
      'This area is for the people who run the platform. ROOT decides which tabs administrators may use.',
      'Changes here affect every customer: a role, plan or status change applies at once.',
    ],
  },
];

/** Converts a pattern to a regular expression; `[name]` matches one non-empty segment. */
function patternToRegExp(pattern: string): RegExp {
  const body = pattern
    .split('/')
    .map((seg) => (/^\[[^\]]+\]$/.test(seg) ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${body}/?$`);
}

/** How many literal segments a pattern has: a literal match beats a dynamic one. */
function staticWeight(pattern: string): number {
  return pattern.split('/').filter((s) => s && !/^\[[^\]]+\]$/.test(s)).length;
}

const COMPILED = PAGE_GUIDES.flatMap((guide) =>
  guide.patterns.map((pattern) => ({ guide, re: patternToRegExp(pattern), weight: staticWeight(pattern) })),
);

/** Removes the query, the hash and a trailing slash. */
function normalise(pathname: string): string {
  const path = pathname.split(/[?#]/)[0] || '/';
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** A plain guide for a page without its own entry, titled like the browser tab. */
export function fallbackGuide(pathname: string): PageGuide {
  // sectionTitle matches by prefix: an unknown address would borrow its parent's name ("Overview",
  // "Projects"), which misleads in a guide, so only a title of the page itself is kept.
  const raw = sectionTitle(pathname);
  const projectSubPage = /^\/dashboard\/projects\/[^/]+\/./.test(pathname);
  const own = raw && !(raw === 'Overview' && pathname !== '/dashboard') && !(projectSubPage && !raw.endsWith(' · Project'));
  const title = own ? raw.replace(/ · Project$/, '') : 'This page';
  return {
    id: 'fallback',
    patterns: [],
    section: pathname.startsWith('/dashboard/projects/') ? 'Project' : 'Workspace',
    title,
    icon: 'page',
    summary: 'The tools for this part of basefyio. Ask the assistant below about anything you see here.',
    items: [
      'The main content of the page, in the centre of the screen',
      'Navigation to related pages in the sidebar on the left',
      'The AI assistant in this panel, aware of the page you are on',
    ],
    tips: [
      'Ask the assistant to explain a setting before you change it.',
      'Changes made on dashboard pages apply to your live projects.',
    ],
    details: [
      'This page has no written guide yet. The assistant below can explain what you see and suggest next steps.',
      'If something here is unclear, send feedback from the header and the team will improve the page.',
    ],
  };
}

/** The guide for a dashboard address; a plain fallback when no entry matches. */
export function resolvePageGuide(pathname: string): PageGuide {
  const path = normalise(pathname || '/');
  let best: { guide: PageGuide; weight: number } | null = null;
  for (const entry of COMPILED) {
    if (entry.re.test(path) && (!best || entry.weight > best.weight)) best = entry;
  }
  return best ? best.guide : fallbackGuide(path);
}
