// i18n-lint-disable-file -- presentations stay English: slide content, exported files and the deck model's messages
import type { Deck } from './schema';

/**
 * The built-in product deck. Public-safe: every fact here comes from the repository
 * (docs/reference/pricing-and-limits.md, docs/reference/*, docs/guides/*, package.json files).
 * A ROOT user can override it with "Edit source" (saved as the ManagementDoc `deck-product`)
 * and go back to this version with "Reset to built-in".
 *
 * Keep text inside Windows-1252 (no arrows or math signs): the PDF export uses Helvetica.
 */
export const productDeck: Deck = {
  id: 'product',
  title: 'basefyio',
  subtitle: 'Product presentation',
  version: '1.0',
  updatedAt: '2026-12-01',
  slides: [
    {
      id: 'title',
      kind: 'title',
      kicker: 'Product presentation',
      title: 'basefyio',
      subtitle: 'Next-gen database. Empowers your next idea.',
      bullets: ['A complete backend for every project: database, auth, storage, APIs and realtime'],
      notes:
        'Open with the tagline. basefyio gives every project its own backend in one place, run from one dashboard.',
    },
    {
      id: 'problem',
      kind: 'bullets',
      kicker: 'The problem',
      title: 'Building a backend means wiring many services together',
      bullets: [
        'A database, sign-in, file storage, an API and realtime updates are separate products to set up',
        'Each one has its own keys, limits, bills and failure modes',
        'Security rules end up spread across code, gateways and consoles',
        'Moving data in or out is a project of its own',
        'Teams spend their first weeks on plumbing instead of the product',
      ],
      notes: 'Keep this short; the audience knows the pain. The point is the number of moving parts.',
    },
    {
      id: 'what',
      kind: 'two-column',
      kicker: 'What basefyio is',
      title: 'One backend per project, ready in minutes',
      columns: [
        {
          title: 'Every project gets',
          bullets: [
            'Its own PostgreSQL database, or a document store',
            'An authentication realm for its end users',
            'Object storage buckets',
            'An automatic REST and SQL API',
            'Realtime data changes, presence and broadcast',
          ],
        },
        {
          title: 'Run from one place',
          bullets: [
            'A dashboard for tables, SQL, users, files and logs',
            'basefyio-js SDK and basefyio-cli',
            'Platform API tokens with scopes',
            'An MCP server so AI agents can work with a project',
          ],
        },
      ],
      notes: 'Source: docs/internal/techdocs/10-overview.md and docs/reference/*.',
    },
    {
      id: 'database',
      kind: 'bullets',
      kicker: 'Database',
      title: 'PostgreSQL 16 with the extensions teams need',
      bullets: [
        'PostgreSQL 16 with pgvector and PostGIS',
        'Connection pooling through PgBouncer on db.basefyio.com:6432 (TLS)',
        'Default extensions provisioned with every project',
        'Advisors scan for security and performance problems, each with a suggested fix',
        'Preview branches of a project',
        'Backups and point-in-time recovery',
      ],
      notes: 'Sources: techdocs 10-overview (PG16, pgvector 0.8.7, PostGIS), project-admin-api.md (advisors, branches, PITR).',
    },
    {
      id: 'auth',
      kind: 'bullets',
      kicker: 'Authentication',
      title: 'Sign-in for your users, built in',
      bullets: [
        'One Keycloak realm per project: users of one project never mix with another',
        'Email and password, magic links, OAuth providers and anonymous sessions',
        'Optional second factor with an authenticator app and recovery codes',
        'Sessions map to database roles (anon, authenticated, service_role), so row-level security applies',
      ],
      notes: 'Sources: docs/reference/auth-api.md, docs/concepts/security-model.md.',
    },
    {
      id: 'storage',
      kind: 'bullets',
      kicker: 'Storage',
      title: 'Files next to your data',
      bullets: [
        'Buckets with public or private access rules',
        'Resumable upload sessions for large files',
        'Image render endpoint: resize, convert and crop on the fly (up to 4096 px)',
        'Public files are served with cache headers',
        'S3 access keys for standard S3 clients, off by default and enabled per server',
      ],
      notes: 'Source: docs/reference/storage-api.md.',
    },
    {
      id: 'api-realtime',
      kind: 'two-column',
      kicker: 'Instant API and realtime',
      title: 'Your schema becomes an API',
      columns: [
        {
          title: 'REST and SQL',
          bullets: [
            'A REST endpoint for every table, with filters, ordering and paging',
            'Remote procedure calls for database functions',
            'A SQL endpoint for the dashboard and service key, behind a SQL guard',
          ],
        },
        {
          title: 'Realtime',
          bullets: [
            'Insert, update and delete events for the tables you enable',
            'Presence: who is on a channel right now',
            'Broadcast between clients without a database round trip',
            'All over one Server-Sent Events stream',
          ],
        },
      ],
      notes: 'Sources: rest-api.md, sql-api.md, realtime-api.md.',
    },
    {
      id: 'data-engine',
      kind: 'bullets',
      kicker: 'Data Engine',
      title: 'Documents and vectors when tables are not the right fit',
      bullets: [
        'Schema-flexible JSON entities with a declared field list',
        'Stored in a document store chosen by the operator: MongoDB, Couchbase, CouchDB or PostgreSQL JSONB',
        'Collections API for document-style projects',
        'Vectors computed from records for similarity search',
      ],
      notes: 'Source: docs/reference/data-engine-api.md, collections-api.md.',
    },
    {
      id: 'ai',
      kind: 'bullets',
      kicker: 'AI',
      title: 'AI features on your own data',
      bullets: [
        'Embeddings stored with pgvector; OpenAI by default, or a self-hosted provider',
        'Retrieval: index files from your buckets, then search them',
        'An AI assistant in the dashboard',
        'MCP server: AI agents work with a project through scoped API tokens',
        'Platform key included from Pro (1,000,000 tokens per project per day); your own key has no limit',
      ],
      notes:
        'Sources: embeddings-api.md, rag-api.md, mcp.md, pricing-and-limits.md. Owner: confirm how the assistant shows the model and the country it runs in before saying so on this slide.',
    },
    {
      id: 'dev-tools',
      kind: 'table',
      kicker: 'Developer tools',
      title: 'SDKs and CLI',
      table: {
        columns: ['Package', 'Version', 'What it does'],
        rows: [
          ['basefyio-js', '2.10.0', 'JavaScript and TypeScript client: data, auth, storage, realtime'],
          ['basefyio-cli', '2.4.1', 'Command line: link projects, push and pull schema, migrations, types, backups'],
          ['basefyio (Python)', '0.1.0', 'Python client; not on PyPI yet'],
          ['@basefyio/geo', '2.0.0', 'SEO and GEO helpers for websites'],
        ],
        caption: 'Versions from each package.json / pyproject.toml on 2026-12-01.',
      },
      notes: 'Re-read the versions from packages/*/package.json before presenting.',
    },
    {
      id: 'migrate',
      kind: 'bullets',
      kicker: 'Move your data in',
      title: 'Start from what you already have',
      bullets: [
        'Import from Supabase: validate the source, then copy schema and data',
        'Create or overwrite a project from a basefyio export archive (ZIP)',
        'Import CSV, XLSX or JSON files into new or existing tables',
        'Export a project at any time: your data is never locked in',
      ],
      notes: 'Source: project-admin-api.md (import-supabase, import-export-zip, export).',
    },
    {
      id: 'operations',
      kind: 'bullets',
      kicker: 'Operations',
      title: 'Run it without a pager',
      bullets: [
        'Nightly backups and point-in-time recovery',
        'Project export and import as one ZIP archive',
        'Preview branches for safe changes',
        'Rolling deploys: the new version takes over before the old one stops',
        'Images signed with cosign, each with an SBOM',
        'Public status page with measured availability',
      ],
      notes: 'Sources: project-admin-api.md, docs/guides/verify-images.md, docs/concepts/sla.md.',
    },
    {
      id: 'security',
      kind: 'bullets',
      kicker: 'Security',
      title: 'Secure by default',
      bullets: [
        'Two kinds of credential: a public anon key and a secret service key',
        'Every API call runs under a database role, so row-level security applies',
        'A SQL guard in front of the SQL endpoint',
        'Optional two-factor sign-in for dashboard users',
        'Audit log of every key-authenticated request and SQL statement',
      ],
      notes: 'Source: docs/concepts/security-model.md.',
    },
    {
      id: 'hosting',
      kind: 'two-column',
      kicker: 'Hosting and ownership',
      title: 'Hosted by us, or on your own servers',
      columns: [
        {
          title: 'Hosted',
          bullets: ['Run for you, nothing to operate', 'Pay per plan, not per request'],
        },
        {
          title: 'Self-hosted',
          bullets: [
            'One installer for the whole stack, upgrades and rollbacks',
            'Runs on hosts without internet access (air-gapped bundles)',
            'Server under AGPL-3.0; SDK under MIT',
          ],
        },
      ],
      notes: 'Sources: pricing-and-limits.md (region), docs/guides/self-hosting-offline.md, LICENSE, packages/sdk/package.json.',
    },
    {
      id: 'pricing',
      kind: 'table',
      kicker: 'Pricing',
      title: 'Simple plans, flat monthly price',
      table: {
        columns: ['', 'Free', 'Pro', 'Enterprise'],
        rows: [
          ['Price per month', '$0', '$20 (launch price; regular $45)', 'Starting at $450 (launch price; regular starting price $600)'],
          ['Projects', '2', '10', '100'],
          ['Database size', '1 GB', '30 GB', '300 GB'],
          ['File storage', '1 GB', '30 GB', '300 GB'],
          ['Team members', '2', '10', '100'],
          ['API requests / month', '50,000', '1,000,000', '10,000,000'],
          ['Bandwidth / month', '1 GB', '50 GB', '500 GB'],
          ['Monthly active users', '50,000', '100,000', 'No limit'],
          ['Priority support', '—', '—', 'Included'],
        ],
        caption: 'Enterprise shows its starting limits; higher limits are quoted. Hosted plans (apps/website/src/lib/content/plan-facts.json). Launch prices run until the end date set in the console; the Billing page shows the values in force.',
      },
      notes: 'Before presenting, compare with the live plans (GET /api/billing/plans); live values can differ from the doc.',
    },
    {
      id: 'roadmap',
      kind: 'closing',
      kicker: 'What is next',
      title: 'Start building today',
      subtitle: 'basefyio.com',
      bullets: [
        'Functions: HTTP, cron and table-event functions (in design)',
        'Dedicated compute sizes (planned, not available yet)',
        'Database standby and automatic failover',
      ],
      notes: 'Roadmap items are plans, not dates. Facts checked 2026-12-01; re-check pricing and versions before each use.',
    },
  ],
};
