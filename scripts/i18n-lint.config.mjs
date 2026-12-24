// Configuration of scripts/i18n-lint.mjs. Paths are repository-relative with forward slashes.
// See docs/ops/i18n-guards.md.

/** Folders that are scanned. */
export const ROOTS = [
  'apps/admin-ui/app',
  'apps/admin-ui/components',
  'apps/admin-ui/lib',
  'apps/admin-ui/contexts',
  'apps/website/src',
];

export const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js'];

/** Never entered, at any depth. */
export const SKIP_DIRS = ['node_modules', '.next', '.turbo', '__tests__', '__mocks__', 'fixtures'];

/** Test and declaration files. */
export const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/;

/** Not scanned, each for a reason. */
export const EXCLUDE = [
  // The deliberate English source of the guided tours (checked by apps/admin-ui/scripts/check-tours.js).
  'apps/admin-ui/lib/tours/definitions/**',
  // Internal pages: the markdown preview and the design reference.
  'apps/admin-ui/app/%5Fmd/**',
  'apps/website/src/app/design/**',
  // The Turkish privacy notice: written in Turkish and not translated.
  'apps/website/src/app/kvkk/**',
  // Generated from the template files. The site shows only what each secret is for, from content/records/function-templates.
  'apps/website/src/lib/function-templates.generated.ts',
];

/**
 * Buckets: a language is switched on for a surface only when its buckets are at zero. The first
 * bucket with a matching glob owns the file, so the order matters.
 */
export const BUCKETS = {
  // Long content of the site. The records of the SEO pages keep their English text in the code; it is exported to
  // content/records and translated from there, so those files opt out with that reason.
  'site-content': [
    'apps/website/src/lib/content/**',
    'apps/website/src/app/guides/best-backend-database-for-startups/**',
  ],
  // Legal pages and notices. The cookie consent banner is interface chrome and stays in `site`.
  'site-legal': [
    'apps/website/src/app/privacy/**',
    'apps/website/src/app/terms/**',
    'apps/website/src/app/subprocessors/**',
    'apps/website/src/app/careers/privacy/**',
    'apps/website/src/components/regional-privacy*.tsx',
    // Names and addresses of the subprocessors page.
    'apps/website/src/lib/subprocessors.ts',
  ],
  site: ['apps/website/src/**'],
  'app-auth': [
    'apps/admin-ui/app/login/**',
    'apps/admin-ui/app/signup/**',
    'apps/admin-ui/app/forgot-password/**',
    'apps/admin-ui/app/reset-password/**',
    'apps/admin-ui/app/set-new-password/**',
    'apps/admin-ui/app/cli-authorize/**',
    'apps/admin-ui/app/mobile-authorize/**',
    'apps/admin-ui/app/mobile-callback/**',
    'apps/admin-ui/app/unsubscribe/**',
    'apps/admin-ui/app/auth/**',
    'apps/admin-ui/components/auth-shell.tsx',
    'apps/admin-ui/components/turnstile-widget.tsx',
  ],
  'app-console': [
    'apps/admin-ui/app/console/**',
    'apps/admin-ui/app/dashboard/admin/**',
    'apps/admin-ui/components/console/**',
    // Imported by console pages only.
    'apps/admin-ui/components/infra-costs-tab.tsx',
    'apps/admin-ui/components/launch-pricing-card.tsx',
    'apps/admin-ui/components/management-doc-page.tsx',
    'apps/admin-ui/components/quickbooks-tab.tsx',
    'apps/admin-ui/lib/decks/**',
  ],
  'app-lib': ['apps/admin-ui/lib/**', 'apps/admin-ui/contexts/**'],
  'app-dashboard': ['apps/admin-ui/app/**', 'apps/admin-ui/components/**'],
};

/**
 * Buckets whose ratchet fails the run. An unarmed bucket is counted and reported, and an increase or
 * a stale baseline only warns. Arm a bucket in the same change that starts extracting its text.
 * `--strict` arms every bucket for one run.
 */
export const ARMED = ['site', 'app-auth'];

/** Zero tolerance, no baseline. Add a glob here once its text has moved into the catalogs. */
export const STRICT_PATHS = [
  // The website's shell and its primitives (docs/ops/i18n-guards.md, "Website").
  'apps/website/src/ui/**',
  'apps/website/src/components/site/**',
  'apps/website/src/components/i18n/**',
  'apps/website/src/components/home/**',
  'apps/website/src/lib/geo/**',
  // /pricing and /enterprise.
  'apps/website/src/app/pricing/**', 'apps/website/src/components/pricing/**', 'apps/website/src/app/enterprise/**', 'apps/website/src/components/enterprise/**',
  // /about and /careers.
  'apps/website/src/app/about/**', 'apps/website/src/app/careers/page.tsx', 'apps/website/src/app/careers/[slug]/**', 'apps/website/src/components/careers/**',
  // The docs frame and the content page templates.
  'apps/website/src/app/docs/**', 'apps/website/src/components/docs/**', 'apps/website/src/components/seo/**', 'apps/website/src/components/changelog/**',
  'apps/website/src/app/blog/**', 'apps/website/src/app/changelog/**', 'apps/website/src/app/use-cases/**',
  'apps/website/src/app/compare/[slug]/**', 'apps/website/src/app/guides/[slug]/**', 'apps/website/src/app/integrations/[slug]/**', 'apps/website/src/app/learn/[slug]/**',
  'apps/website/src/app/compare/page.tsx', 'apps/website/src/app/guides/page.tsx', 'apps/website/src/app/integrations/page.tsx', 'apps/website/src/app/learn/page.tsx',
  // The legal pages, the regional privacy pop-up and the long content.
  'apps/website/src/app/privacy/**', 'apps/website/src/app/terms/**', 'apps/website/src/app/subprocessors/**', 'apps/website/src/app/careers/privacy/**', 'apps/website/src/components/regional-privacy*.tsx', 'apps/website/src/lib/subprocessors.ts',
  'apps/website/src/app/guides/best-backend-database-for-startups/**', 'apps/website/src/lib/content/**',
  // /status, /cli-connect and the plan helpers.
  'apps/website/src/app/status/**', 'apps/website/src/app/cli-connect/**', 'apps/website/src/lib/platform-data.ts',
  // The dashboard's shell, its helpers and primitives (docs/ops/i18n-extraction.md).
  'apps/admin-ui/app/dashboard/layout.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/layout.tsx',
  'apps/admin-ui/app/dashboard/error.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/error.tsx', 'apps/admin-ui/app/error.tsx', 'apps/admin-ui/app/global-error.tsx',
  'apps/admin-ui/components/dashboard-shell.tsx', 'apps/admin-ui/components/project-shell.tsx', 'apps/admin-ui/components/header.tsx',
  'apps/admin-ui/components/dashboard-sidebar.tsx', 'apps/admin-ui/components/sidebar-control.tsx', 'apps/admin-ui/components/notifications-bell.tsx',
  'apps/admin-ui/components/organization-chooser.tsx', 'apps/admin-ui/components/organization-kind.tsx', 'apps/admin-ui/components/organization-kind-badge.tsx',
  'apps/admin-ui/components/active-team-note.tsx', 'apps/admin-ui/components/page-guide.tsx', 'apps/admin-ui/components/page-guide-panel.tsx', 'apps/admin-ui/components/console/admin-page-guide.tsx',
  'apps/admin-ui/components/context-help-panel.tsx', 'apps/admin-ui/components/context-help-content.tsx', 'apps/admin-ui/components/feedback-modal.tsx',
  'apps/admin-ui/components/theme-toggle.tsx', 'apps/admin-ui/components/beta-badge.tsx', 'apps/admin-ui/components/not-found-view.tsx', 'apps/admin-ui/components/session-ended-notice.tsx',
  'apps/admin-ui/components/changelog-popup.tsx', 'apps/admin-ui/components/changelog-widget.tsx', 'apps/admin-ui/components/side-panel-backdrop.tsx',
  'apps/admin-ui/components/ai-availability-notice.tsx', 'apps/admin-ui/components/project-paused-notice.tsx', 'apps/admin-ui/components/card-required-notice.tsx',
  'apps/admin-ui/components/on-demand.tsx', 'apps/admin-ui/components/messages-provider.tsx', 'apps/admin-ui/components/segment-messages.tsx', 'apps/admin-ui/components/ui/**',
  'apps/admin-ui/lib/i18n/**', 'apps/admin-ui/lib/dashboard-context.tsx', 'apps/admin-ui/lib/page-guides.ts', 'apps/admin-ui/lib/context-help-data.ts',
  'apps/admin-ui/lib/section-title.ts', 'apps/admin-ui/lib/feedback-media.ts', 'apps/admin-ui/lib/feedback-error-text.ts',
  // The team page and what only it renders.
  'apps/admin-ui/app/dashboard/team/page.tsx', 'apps/admin-ui/app/dashboard/team/layout.tsx', 'apps/admin-ui/app/dashboard/org/\[publicId\]/members/**', 'apps/admin-ui/components/team-oauth-completion.tsx', 'apps/admin-ui/components/github-token-connect.tsx',
  // The account and profile pages.
  'apps/admin-ui/app/dashboard/account/page.tsx', 'apps/admin-ui/app/dashboard/account/layout.tsx', 'apps/admin-ui/app/dashboard/profile/**', 'apps/admin-ui/components/download-my-data.tsx',
  // The feedbacks page.
  'apps/admin-ui/app/dashboard/feedbacks/**',
  // The organization pages.
  'apps/admin-ui/app/dashboard/org/**',
  // The changelog pages, in the dashboard and public.
  'apps/admin-ui/app/dashboard/changelog/**', 'apps/admin-ui/app/changelog/**',
  // The overview, the project list and the overview of a project; the ROOT alerts.
  'apps/admin-ui/app/dashboard/(home)/**', 'apps/admin-ui/app/dashboard/projects/(list)/**', 'apps/admin-ui/app/dashboard/projects/[id]/(overview)/**',
  'apps/admin-ui/components/overview-charts.tsx', 'apps/admin-ui/components/project-detail.tsx', 'apps/admin-ui/components/project-resources-card.tsx',
  'apps/admin-ui/components/project-plan-summary.tsx', 'apps/admin-ui/components/project-provisioning-view.tsx', 'apps/admin-ui/components/move-to-trash-dialog.tsx',
  'apps/admin-ui/components/trashed-project-activity-dialog.tsx', 'apps/admin-ui/components/root-alert*.tsx',
  'apps/admin-ui/lib/overview-charts.ts', 'apps/admin-ui/lib/project-provisioning.ts', 'apps/admin-ui/lib/project-status.ts',
  // The billing and usage pages.
  'apps/admin-ui/app/dashboard/billing/**', 'apps/admin-ui/app/dashboard/usage/**', 'apps/admin-ui/components/billing-plan-change-dialog.tsx', 'apps/admin-ui/components/usage-meter.tsx',
  'apps/admin-ui/lib/billing-format.ts', 'apps/admin-ui/lib/billing-page.ts', 'apps/admin-ui/lib/billing-summary.ts', 'apps/admin-ui/lib/payfyio-checkout.ts', 'apps/admin-ui/lib/plan-resources.ts',
  // Import and migration. What the New Project dialog and lib/*-migration write is not extracted yet.
  'apps/admin-ui/components/import-data-dialog.tsx', 'apps/admin-ui/lib/import-plan.ts', 'apps/admin-ui/app/dashboard/projects/[id]/tables/layout.tsx', 'apps/admin-ui/components/import-progress-toast.tsx', 'apps/admin-ui/components/import-reconciliation-table.tsx', 'apps/admin-ui/components/project-import-log-card.tsx', 'apps/admin-ui/lib/import-progress-context.tsx', 'apps/admin-ui/components/migration-batch-progress.tsx', 'apps/admin-ui/components/migration-console-log.tsx', 'apps/admin-ui/components/migration-database-list.tsx', 'apps/admin-ui/components/migration-panes.tsx', 'apps/admin-ui/components/migration-proposal.tsx', 'apps/admin-ui/components/migration-schema-options.tsx', 'apps/admin-ui/components/migration-steps.tsx', 'apps/admin-ui/components/migration-table-picker.tsx', 'apps/admin-ui/components/appwrite-connection-form.tsx', 'apps/admin-ui/components/couchbase-connection-form.tsx', 'apps/admin-ui/components/mssql-connection-form.tsx', 'apps/admin-ui/components/mysql-connection-form.tsx', 'apps/admin-ui/components/pocketbase-connection-form.tsx', 'apps/admin-ui/components/create-project-dialog-lazy.tsx', 'apps/admin-ui/components/repo-migrations-panel.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/integrations/layout.tsx',
  // The New Project dialog and what lib/*-migration writes into its console.
  'apps/admin-ui/components/create-project-dialog.tsx', 'apps/admin-ui/components/create-project-type-step.tsx', 'apps/admin-ui/lib/*-migration.ts', 'apps/admin-ui/lib/migration-*.ts',
  // Sheet to App.
  'apps/admin-ui/app/dashboard/blueprints/**', 'apps/admin-ui/components/blueprints.tsx', 'apps/admin-ui/lib/blueprint-draft.ts', 'apps/admin-ui/lib/sheet-header.ts',
  // Import and migration.
  'apps/admin-ui/components/import-data-dialog.tsx', 'apps/admin-ui/lib/import-plan.ts', 'apps/admin-ui/app/dashboard/projects/\\[id\\]/tables/layout.tsx', 'apps/admin-ui/components/import-progress-toast.tsx', 'apps/admin-ui/components/import-reconciliation-table.tsx', 'apps/admin-ui/components/project-import-log-card.tsx', 'apps/admin-ui/lib/import-progress-context.tsx', 'apps/admin-ui/components/migration-batch-progress.tsx', 'apps/admin-ui/components/migration-console-log.tsx', 'apps/admin-ui/components/migration-database-list.tsx', 'apps/admin-ui/components/migration-panes.tsx', 'apps/admin-ui/components/migration-proposal.tsx', 'apps/admin-ui/components/migration-schema-options.tsx', 'apps/admin-ui/components/migration-steps.tsx', 'apps/admin-ui/components/migration-table-picker.tsx', 'apps/admin-ui/components/appwrite-connection-form.tsx', 'apps/admin-ui/components/couchbase-connection-form.tsx', 'apps/admin-ui/components/mssql-connection-form.tsx', 'apps/admin-ui/components/mysql-connection-form.tsx', 'apps/admin-ui/components/pocketbase-connection-form.tsx', 'apps/admin-ui/components/create-project-dialog-lazy.tsx', 'apps/admin-ui/components/repo-migrations-panel.tsx', 'apps/admin-ui/app/dashboard/projects/\\[id\\]/integrations/layout.tsx',
  // Functions. Not yet: the code, schedules and triggers tabs and the frame of one function's page.
  'apps/admin-ui/app/dashboard/projects/[id]/functions/**', 'apps/admin-ui/app/dashboard/projects/[id]/settings/layout.tsx',
  'apps/admin-ui/components/functions/alerts-card.tsx', 'apps/admin-ui/components/functions/database-path-card.tsx', 'apps/admin-ui/components/functions/egress-card.tsx', 'apps/admin-ui/components/functions/functions-page.tsx', 'apps/admin-ui/components/functions/functions-unavailable.tsx',
  'apps/admin-ui/components/functions/invocations-tab.tsx', 'apps/admin-ui/components/functions/log-lines.tsx', 'apps/admin-ui/components/functions/logs-tab.tsx', 'apps/admin-ui/components/functions/metrics-tab.tsx', 'apps/admin-ui/components/functions/overview-tab.tsx', 'apps/admin-ui/components/functions/secrets-panel.tsx',
  'apps/admin-ui/components/functions/template-picker.tsx', 'apps/admin-ui/components/functions/test-request-editor.tsx', 'apps/admin-ui/components/functions/versions-tab.tsx', 'apps/admin-ui/components/functions/use-functions-capability.ts',
  'apps/admin-ui/components/functions/functions-settings-card.tsx', 'apps/admin-ui/components/functions/functions-usage-card.tsx',
  'apps/admin-ui/lib/function-templates.ts',
  // Database, row-level security and documents.
  'apps/admin-ui/app/dashboard/projects/[id]/database/**', 'apps/admin-ui/components/database-roles-panel.tsx', 'apps/admin-ui/components/database-read-only-listing.tsx', 'apps/admin-ui/components/rls-policy-editor.tsx', 'apps/admin-ui/lib/rls-policies.ts', 'apps/admin-ui/components/entity-documents-panel.tsx', 'apps/admin-ui/components/collection-documents-panel.tsx', 'apps/admin-ui/components/documents-transfer.tsx', 'apps/admin-ui/components/entity-vectors-dialog.tsx', 'apps/admin-ui/lib/data-transfer.ts', 'apps/admin-ui/lib/entity-delete.ts',
  // Storage.
  'apps/admin-ui/app/dashboard/projects/[id]/storage/**', 'apps/admin-ui/components/storage-browser.tsx', 'apps/admin-ui/lib/storage-limits.ts', 'apps/admin-ui/lib/storage-rename.ts',
  // Realtime.
  'apps/admin-ui/app/dashboard/projects/[id]/realtime/**', 'apps/admin-ui/components/realtime-*.tsx', 'apps/admin-ui/lib/realtime-inspector.ts', 'apps/admin-ui/lib/realtime-channel-access.ts',
  // Embeddings.
  'apps/admin-ui/app/dashboard/projects/[id]/embeddings/**', 'apps/admin-ui/lib/embedding-key-card.ts',
  // Integrations.
  'apps/admin-ui/app/dashboard/projects/[id]/integrations/**', 'apps/admin-ui/lib/integration-access.ts',
  // MCP.
  'apps/admin-ui/components/mcp-connect.tsx', 'apps/admin-ui/components/mcp-setup.tsx',
  'apps/admin-ui/components/project-advisors-panel.tsx', 'apps/admin-ui/components/project-slow-queries-panel.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/advisors/**',
  'apps/admin-ui/components/project-branches-panel.tsx', 'apps/admin-ui/components/branch-schema-diff-dialog.tsx', 'apps/admin-ui/lib/branch-progress.ts', 'apps/admin-ui/app/dashboard/projects/[id]/branches/**',
  // Backup and export.
  'apps/admin-ui/app/dashboard/projects/[id]/export/page.tsx',
  'apps/admin-ui/components/project-pitr-panel.tsx', 'apps/admin-ui/components/project-backup-health-panel.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/export/layout.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/backup/**',
  'apps/admin-ui/components/project-costs-panel.tsx',
  // The table editor, its dialogs and the field types.
  'apps/admin-ui/app/dashboard/projects/[id]/tables/**', 'apps/admin-ui/components/table-editor.tsx', 'apps/admin-ui/components/create-table-dialog.tsx', 'apps/admin-ui/components/create-entity-dialog.tsx', 'apps/admin-ui/components/field-type-selector.tsx', 'apps/admin-ui/lib/pg-field-types.ts', 'apps/admin-ui/lib/db-error.ts',
  'apps/admin-ui/components/duplicate-cleaner-dialog.tsx', 'apps/admin-ui/components/repair-primary-keys-dialog.tsx',
  'apps/admin-ui/components/database-advisor.tsx', 'apps/admin-ui/components/project-advisor-section.tsx',
  'apps/admin-ui/app/dashboard/projects/[id]/api-explorer/**', 'apps/admin-ui/app/dashboard/projects/[id]/logs/**',
  'apps/admin-ui/components/sql-editor.tsx', 'apps/admin-ui/components/query-editor.tsx', 'apps/admin-ui/lib/sql-file.ts', 'apps/admin-ui/lib/sql-separate-run.ts', 'apps/admin-ui/app/dashboard/projects/[id]/sql/**',
  'apps/admin-ui/components/project-flows.tsx', 'apps/admin-ui/lib/flow-headers.ts', 'apps/admin-ui/lib/flow-body.ts', 'apps/admin-ui/lib/flow-input.ts', 'apps/admin-ui/app/dashboard/projects/[id]/flows/layout.tsx',
  'apps/admin-ui/components/ai-assistant.tsx', 'apps/admin-ui/components/ai-assistant-v2.tsx', 'apps/admin-ui/lib/agent-sql.ts', 'apps/admin-ui/lib/ai-project.ts', 'apps/admin-ui/lib/ai-plan-handoff.ts', 'apps/admin-ui/lib/ai-availability.ts',
  // Project auth.
  'apps/admin-ui/app/dashboard/projects/[id]/auth/**', 'apps/admin-ui/components/project-auth.tsx', 'apps/admin-ui/lib/smtp-form.ts', 'apps/admin-ui/lib/hosted-login.ts', 'apps/admin-ui/lib/oauth-errors.ts',
  // The API token form (the list, components/api-tokens.tsx, is not extracted yet) and the copy helper.
  'apps/admin-ui/app/dashboard/account/api-tokens/**', 'apps/admin-ui/components/api-token-create.tsx', 'apps/admin-ui/lib/copy-text.ts',
  // The Connect page and dialog.
  'apps/admin-ui/components/connection-strings.tsx', 'apps/admin-ui/components/connection-strings-lazy.tsx', 'apps/admin-ui/components/api-keys-panel.tsx', 'apps/admin-ui/lib/db-tls-examples.ts', 'apps/admin-ui/app/dashboard/projects/[id]/connect/page.tsx',
  // Project settings, the data access switches and the list of API tokens.
  'apps/admin-ui/components/project-settings-view.tsx', 'apps/admin-ui/components/data-access-options.tsx', 'apps/admin-ui/components/api-tokens.tsx', 'apps/admin-ui/components/custom-domains-card.tsx', 'apps/admin-ui/app/dashboard/projects/[id]/settings/layout.tsx',
  // One function's page: frame, code, schedules, triggers; and the leave guard.
  'apps/admin-ui/components/functions/function-detail.tsx', 'apps/admin-ui/components/functions/code-tab.tsx', 'apps/admin-ui/components/functions/schedules-tab.tsx', 'apps/admin-ui/components/functions/triggers-tab.tsx', 'apps/admin-ui/lib/function-files.ts', 'apps/admin-ui/lib/use-leave-guard.ts',
  // Guided tours and the small shared pieces.
  'apps/admin-ui/components/tour/tour-provider.tsx', 'apps/admin-ui/components/tour/tour-button.tsx', 'apps/admin-ui/lib/tours/runner.ts', 'apps/admin-ui/lib/tours/text.ts', 'apps/admin-ui/components/export-progress-toast.tsx', 'apps/admin-ui/lib/progress-toast.ts', 'apps/admin-ui/components/project-activity-timeline.tsx', 'apps/admin-ui/components/db-tls-notice.tsx',
  // Operator console: reliability, functions, storage, tests, techdocs and costs pages.
  'apps/admin-ui/app/console/reliability/**', 'apps/admin-ui/app/console/functions/**', 'apps/admin-ui/app/console/storage/**', 'apps/admin-ui/app/console/tests/**', 'apps/admin-ui/app/console/techdocs/**', 'apps/admin-ui/app/console/costs/**',
  // Console: infrastructure costs, QuickBooks, launch pricing, management documents, presentation viewer.
  'apps/admin-ui/components/infra-costs-tab.tsx', 'apps/admin-ui/components/quickbooks-tab.tsx', 'apps/admin-ui/components/launch-pricing-card.tsx', 'apps/admin-ui/components/management-doc-page.tsx',
  'apps/admin-ui/components/console/deck/**', 'apps/admin-ui/app/console/investor-presentation/**', 'apps/admin-ui/app/console/product-presentation/**',
  // The rest of the operator console and the platform administration.
  'apps/admin-ui/app/console/**', 'apps/admin-ui/components/console/**', 'apps/admin-ui/app/dashboard/admin/**',
  // The dashboard's proxy routes: their sentences are shown by code.
  'apps/admin-ui/app/api/proxy/**',
];

/** Names that hold user-visible text, both as JSX attributes and as object fields. */
export const TEXT_FIELDS = [
  'label', 'title', 'description', 'placeholder', 'text', 'message', 'heading',
  'confirmText', 'confirmLabel', 'cancelText', 'cancelLabel', 'summary', 'desc', 'hint', 'caption', 'note', 'tooltip', 'helperText', 'emptyText', 'subtitle',
];

/** More such names, for the files under a glob. */
export const EXTRA_TEXT_FIELDS = {
  'apps/website/src/**': ['lead', 'intro', 'eyebrow', 'kicker', 'windowTitle', 'shotAlt', 'answer', 'question', 'cta', 'sub', 'body'],
};

/**
 * Files where a constant shown as text counts as that text: `const X = 'Some text'` with `{X}`,
 * `title={X}` or `{TABLE[key]}` in the same file. Not the dashboard: its baseline was taken without it.
 */
export const RESOLVE_CONSTS = ['apps/website/src/**'];

/** Text only as JSX attributes. */
export const TEXT_ATTRIBUTES = ['aria-label', 'alt'];

/** State setters whose first argument is shown to the user: setError, setFormMessage, setNotice. */
export const TEXT_SETTERS = /^set(?:[A-Z]\w*)?(?:Error|Message|Notice)$/;

/** Elements and components whose text is code. */
export const CODE_ELEMENTS = /^(?:code|pre|kbd|samp|style|script|Code|InlineCode|CodeBlock|CodeWindow|CodeSnippet|Kbd|Pre)$/;

/** Words that read the same in every language, besides the glossary's never-translate terms. */
export const NEUTRAL_WORDS = ['NULL', 'PK', 'FK', 'GET', 'POST', 'PUT', 'PATCH', 'KB', 'MB', 'GB', 'TB', 'ms', 'px', 'ID', 'UUID', 'IP', 'IPv4', 'IPv6', 'AI', 'OK', 'USD', 'UTC', 'CPU', 'RAM', 'DNS', 'SSL', 'PNG', 'PDF', 'HTML', 'CSS', 'YAML', 'XML'];

export const BASELINE_FILE = 'scripts/i18n-lint.baseline.json';
