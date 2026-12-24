/**
 * The English lines the API writes for one screen each: the setup and the copy of a preview branch, a blueprint, a
 * point-in-time restore, a flow run, a function call, the SQL check of the assistant and so on. Written like
 * SERVER_TEXTS in texts.ts, with their texts in the dashboard's serverTexts.json (or serverErrors.json, where the line
 * is also a refusal). A table for each screen, so that a line is only ever looked up among those the screen can show;
 * the lookups are in screen-text-codes.ts.
 *
 * The code is read from the finished line when the API answers, so rows written before a code existed have one too. A
 * wording that changed keeps its old line here. Not here, and shown in English: what a database, a provider or a
 * customer's own code said. screen-texts.spec.ts checks every line against the source of the service that writes it.
 */
export type ScreenTexts = readonly (readonly [code: string, text: string])[];

/** Why the setup of a project or a preview branch ended (project-provisioning-state.ts, projects.service.ts). */
export const SETUP_TEXTS: ScreenTexts = [
  // The first one is any of the others, with where a reset left the previous branch.
  ['SETUP_FAILED_IN_TRASH', '{reason@} The previous "{branch}" is in the trash and can be restored for 24 hours.'],
  ['SETUP_FAILED', 'Project setup failed'],
  ['SETUP_FAILED', 'Project setup failed: unknown error'],
  ['SETUP_FAILED_REASON', 'Project setup failed: {reason}'],
  ['SETUP_TIMED_OUT', 'Setup did not finish within 10 minutes. Everything created for it was removed. Retry or delete the project.'],
  ['SETUP_BRANCH_INTERRUPTED', 'Branch setup was interrupted (the server restarted while it ran). Everything created for it was removed. Retry or delete the branch.'],
  ['SETUP_BRANCH_TIMED_OUT', 'Branch setup did not finish within {minutes#} minute(s). Its database and auth realm are being removed; retry or delete the branch once the server has finished that (at most 10 minutes).'],
  ['SETUP_BRANCH_TIMED_OUT_RUNNING', 'Branch setup did not finish within {minutes#} minute(s) (still running: {steps@}). Its database and auth realm are being removed; retry or delete the branch once the server has finished that (at most 10 minutes).'],
  ['ACTIVITY_LIST', '{first@!}, {rest@!}'],
  ['SETUP_STEP_DATABASE', 'database'],
  ['SETUP_STEP_AUTHENTICATION', 'authentication'],
  ['SETUP_STEP_API', 'api'],
  ['SETUP_PARENT_DELETED', 'The parent project was deleted while this branch was being set up.'],
];

/** The rest of what a preview branch says about its copy; BRANCH_NOT_COPIED in activity-texts.ts has the other lines. */
export const BRANCH_COPY_TEXTS: ScreenTexts = [
  ['BRANCH_COPY_INTERRUPTED', 'The copy was interrupted by a platform update. Reset the branch to copy it again.'],
  ['BRANCH_PARENT_DELETED', 'The parent project was deleted before the copy could start.'],
];

/** The changes of a blueprint or a migration (migration-diff.ts). */
export const PLAN_TEXTS: ScreenTexts = [
  ['PLAN_REMOVE_LINK', 'Remove link {from} -> {to}'],
  ['PLAN_ADD_LINK', 'Add link {link} (existing rows must match, and {target} must be unique)'],
  ['PLAN_CREATE_TABLE', 'Create table "{table}" with {count#} column(s)'],
  ['PLAN_DROP_TABLE', 'Drop table "{table}" (data loss)'],
  ['PLAN_SET_KEY', 'Make "{column}" the primary key of "{table}" (its values must be unique and not empty)'],
  ['PLAN_SET_KEY_DROP_ID', 'Make "{column}" the primary key of "{table}" (its values must be unique and not empty) and drop the generated "id" column (data loss)'],
  ['PLAN_ADD_ID', 'Add a generated "id" column to "{table}" as its primary key'],
  ['PLAN_ADD_COLUMN', 'Add column "{column}" ({type})'],
  ['PLAN_DROP_COLUMN', 'Drop column "{column}" (data loss)'],
  ['PLAN_CHANGE_TYPE', 'Change "{column}" type {from} → {to} (may fail/lose data)'],
];

/** What a blueprint notes while it is made and after its rows were imported (blueprint*.ts, collection.service.ts). */
export const BLUEPRINT_TEXTS: ScreenTexts = [
  ['BLUEPRINT_COLUMN_RENAMED', '{table}: column "{column}" is a system column ({name}) and was renamed to {renamed}'],
  ['BLUEPRINT_TABLE_EXISTED', '{table}: the table already existed, so its rows were not imported (an existing table is never written to)'],
  ['BLUEPRINT_NO_SHEET', '{table}: no sheet named "{sheet}" in the uploaded file, so no rows were imported'],
  ['BLUEPRINT_ROWS_SKIPPED', '{table}: {count#} row(s) did not fit the column types and were skipped'],
  ['BLUEPRINT_ROWS_LEFT', '{table}: {done#} of {total#} row(s) imported, {left#} not imported'],
  ['BLUEPRINT_ROWS_IMPORTED', '{table}: {done#} of {total#} row(s) imported'],
  ['BLUEPRINT_NO_COLUMNS', "{table}: none of the sheet's columns match the table, so no rows were imported"],
  ['BLUEPRINT_ROWS_FAILED', '{table}: rows were not imported ({error})'],
  ['BLUEPRINT_LINK_FAILED', 'Link {link} was not added ({error})'],
  ['BLUEPRINT_NEEDS_POLICIES', 'Row-level security is on and only the service key has a policy: add policies before reading these tables with the anon or user key.'],
];

/** The progress and the end of a point-in-time restore; why one failed is RECOVERY_FAILED in activity-texts.ts. */
export const RECOVERY_PROGRESS: ScreenTexts = [
  ['RECOVERY_QUEUED', 'Waiting for a free restore slot'],
  ['RECOVERY_STARTING', 'Starting the restore'],
  ['RECOVERY_CHECKING', 'Checking backups and free space'],
  ['RECOVERY_CHECKING', 'Checking the backup archive and the recovery workspace'],
  ['RECOVERY_LOADING_BASE', 'Downloading the base backup'],
  ['RECOVERY_LOADING_LOG', 'Downloading the change log (WAL)'],
  ['RECOVERY_LOADING_SNAPSHOT', 'Downloading the nearest snapshot'],
  ['RECOVERY_REPLAYING', 'Replaying the change log up to the requested time'],
  ['RECOVERY_REBUILDING', 'Restoring the platform backup and replaying changes up to your time'],
  ['RECOVERY_EXTRACTING', 'Extracting your database from the recovered copy'],
  ['RECOVERY_SAVING_COPY', 'Saving a copy of your current database first'],
  ['RECOVERY_WRITING', 'Writing the recovered data into your database'],
  ['RECOVERY_WRITING_AT_ONCE', 'Writing the recovered data into your database (all or nothing)'],
  ['RECOVERY_DONE', 'Database recovered to the requested point in time'],
  ['RECOVERY_DONE_UNDO', 'Database recovered to {time}. To undo it, recover to {before} (just before this restore started). A copy of the previous database is also kept for {days#} days.'],
  ['RECOVERY_DONE_SNAPSHOT', 'No continuous backup covers {time} yet, so the database was restored to the nearest snapshot, taken {taken}. Changes made after that snapshot are not included.'],
  ['RECOVERY_STOPPED_WRITING', 'The restore was interrupted by a platform restart before it finished. Writing into your database had started; check your data or start the restore again.'],
  ['RECOVERY_INTERRUPTED', 'The restore was interrupted by a platform restart before it finished. Your database was not changed. Start it again.'],
  ['RECOVERY_WAITED_TOO_LONG', 'The restore waited too long for a free slot and was cancelled. Your database was not changed.'],
];

/** Why a primary key could not be added; the other reasons (KEY_*) are in SERVER_TEXTS. */
export const KEY_REPAIR_TEXTS: ScreenTexts = [
  ['KEY_OUT_OF_TIME', 'time budget exhausted; run again to continue'],
  ['KEY_TABLE_NAME', 'unsupported table name'],
  ['KEY_COLUMN_NAME', 'unsupported column name in the key'],
];

/** Why a flow run or one of its actions failed (flows.service.ts, flow-url-guard.ts, flow-template.ts). */
export const FLOW_TEXTS: ScreenTexts = [
  ['FLOW_PROJECT_DELETED', 'The project was deleted.'],
  ['FLOW_RUN_INTERRUPTED', 'The run was interrupted: {error}'],
  ['FLOW_ACTION_ANSWERED', 'action {number#} ({type}) was answered with HTTP {status#}'],
  ['FLOW_ACTION_FAILED', 'action {number#} ({type}) failed'],
  ['FLOW_SQL_UNAVAILABLE', 'SQL is not available on this server'],
  ['FLOW_URL_MISSING', 'missing url'],
  ['FLOW_REDIRECTED', 'redirect not followed; use the final URL'],
  ['FLOW_TIMED_OUT', 'timed out after {ms#} ms'],
  ['FLOW_ACTION_UNKNOWN', 'unknown action type'],
  ['FLOW_URL_INVALID', 'invalid url'],
  ['FLOW_URL_NOT_HTTP', 'only http(s) urls are allowed'],
  ['FLOW_URL_HOST_NOT_ALLOWED', 'url host is not allowed'],
  ['FLOW_URL_HOST_NOT_RESOLVED', 'url host could not be resolved'],
  ['FLOW_PATH_VALUE', 'The value of {path} cannot be used in the URL path'],
];

/** Why a run, a delivery or a call of a function failed (modules/edge-functions). */
export const FUNCTION_TEXTS: ScreenTexts = [
  ['FN_TIMETABLE_STOPPED', 'The next run could not be worked out from this timetable. Save the schedule again to restart it.'],
  ['FN_NOT_STARTED', 'The run could not be started.'],
  ['FN_DELIVERIES_PAUSED', 'The function failed too often in a row; deliveries resume after a pause.'],
  ['FN_SERVER_OFF', 'Functions are switched off on this server.'],
  ['FN_PROJECT_NOT_ACTIVE', 'The project is not active.'],
  ['FN_SUSPENDED', 'Functions are suspended for this project. Contact support@basefyio.com.'],
  ['FN_PROJECT_OFF', 'Functions are not enabled for this project.'],
  ['FN_NOT_IN_PLAN', "Functions are not included in this team's plan."],
  ['FN_NO_VERSION', 'The function is disabled or has no active version.'],
  ['FN_NO_VERSION', 'The function is disabled, deleted or has no active version.'],
  ['FN_QUOTA_REACHED', 'Monthly call quota reached.'],
  ['FN_QUOTA_USED', 'This project has used its {count#} function calls for this month. Upgrade the plan for more.'],
  ['FN_EVENT_TOO_LARGE', 'The event body is larger than the plan allows.'],
  ['FN_NO_SLOT', 'No free slot for this project right now.'],
  ['FN_PROJECT_BUSY', 'This project has too many function calls in flight; try again shortly.'],
  ['FN_FREE_BUSY', 'Free-plan function capacity is busy right now; try again shortly, or upgrade the plan for reserved capacity.'],
  ['FN_BUSY', 'Too many function calls are in flight; try again shortly.'],
  ['FN_ADDRESS_BUSY', 'This function takes at most {max#} {what:calls|preflights=preflight requests} a minute from one address; try again shortly.'],
  ['FN_TEAM_BUSY', "This team's functions use all of their sandboxes; try again shortly."],
  ['FN_RUNTIME_ANSWERED', 'Runtime answered {code}'],
  ['FN_ANSWERED', 'The function answered HTTP {status#}'],
  ['FN_REQUEST_TOO_LARGE', 'The request body is larger than {maxBytes#} bytes.'],
  ['FN_RESPONSE_TOO_LARGE', "The function's response is larger than {maxBytes#} bytes."],
  ['FN_RESPONSE_CUT', 'The response was larger than {maxBytes#} bytes (response_too_large) and was cut; the caller saw a broken connection.'],
  ['FN_NO_RUNTIME', 'The functions runtime is not available on this server.'],
  ['FN_RUNTIME_UNREACHABLE', 'The functions runtime is not reachable; try again shortly.'],
  ['FN_RUNTIME_UNREACHABLE', 'The functions runtime is not reachable.'],
  ['FN_SERVICE_UNAVAILABLE', 'The service is temporarily unavailable.'],
  ['FN_TIMED_OUT', 'The function did not answer within its wall-clock limit.'],
  ['FN_REFUSED', 'The runtime refused the call.'],
  ['FN_NOT_COMPLETED', 'The call could not be completed.'],
  ['FN_RELOADED', 'The function is being reloaded too often; try again shortly.'],
  ['FN_NO_BUNDLE', 'The active version has no built bundle.'],
  ['FN_NOT_LOADED', 'The function could not be loaded; try again shortly.'],
  ['FN_START_FAILED', 'The function failed to start.'],
  ['FN_SECRET_UNREADABLE', 'The signing secret cannot be read; rotate it.'],
  ...FLOW_TEXTS.filter(([code]) => code.startsWith('FLOW_URL_') && code !== 'FLOW_URL_MISSING'),
];

/** Why vectors are not up to date (tenant-embedding.service.ts, data-vector-embedder.service.ts). */
export const EMBEDDING_TEXTS: ScreenTexts = [
  ['EMBED_NOT_QUEUED', 'Could not queue the re-embed job: {error}'],
  ['EMBED_NO_PGVECTOR', 'pgvector is not enabled for this project. Enable it first via the admin API.'],
  ['EMBED_NO_KEY', 'No {provider} API key configured. Set a per-project key or the platform {variable}.'],
  ['EMBED_NOT_PLATFORM_MODE', 'The entity is not in platform mode.'],
  ['EMBED_TOO_WIDE', '{model} produces {dimensions#}-dimensional vectors; at most {max#} are stored.'],
  ['EMBED_REFUSED', 'The embedding provider refused the request.'],
  ['EMBED_STOPPED', 'Stopped after {pages#} pages in a row failed: {error}'],
];

/** What the assistant's SQL check says (ai-sql-validator.service.ts). What PostgreSQL says about a statement is quoted. */
export const SQL_CHECK_TEXTS: ScreenTexts = [
  ['SQL_CHECK_VALID', 'Valid: the database accepted this SQL without running it.'],
  ['SQL_CHECK_VALID_SCHEMA', 'Syntax is valid. Schema changes are checked against the database when they run.'],
  ['SQL_CHECK_SOME', '{done#} of {total#} statements checked; {rest@}'],
  ['SQL_CHECK_REST_LATER', 'the rest are checked when they run.'],
  ['SQL_CHECK_NOT_CHECKED', 'Not checked.'],
  ['SQL_CHECK_NO_STATEMENT', 'No SQL statement to check.'],
  ['SQL_CHECK_PARENTHESES', 'A statement in parentheses is checked when it runs.'],
  ['SQL_CHECK_ANALYZE', 'EXPLAIN ANALYZE runs its statement, so it is checked only when it runs.'],
  ['SQL_CHECK_COMMAND', '{command} statements are not checked before they run.'],
  ['SQL_CHECK_SOME_COMMAND', '{done#} of {total#} statements checked; {command} statements are not checked before they run.'],
  ['SQL_CHECK_TIMED_OUT', 'The check timed out; it is checked when it runs.'],
  ['SQL_CHECK_NEW_OBJECT', 'It uses an object an earlier statement creates, so it is checked when it runs.'],
  ['SQL_CHECK_WRITES', 'It calls a function that writes; it is checked when it runs.'],
  ['SQL_CHECK_TOO_LONG', 'This SQL is too long to check here; it is checked when it runs.'],
  ['SQL_CHECK_FORBIDDEN', 'Forbidden SQL operation: {operation}. The SQL editor refuses it as well.'],
  ['SQL_CHECK_NOT_SPLIT', 'This SQL could not be split into statements to check it.'],
  ['SQL_CHECK_TOO_MANY', 'More than {max#} statements; they are checked when they run.'],
  ['SQL_CHECK_UNREACHABLE', 'Could not reach the project database to check this SQL.'],
  ['SQL_CHECK_STATEMENT_LINE', 'Statement {number#} (line {line#}): {error}'],
  ['SQL_CHECK_STATEMENT', 'Statement {number#}: {error}'],
  ['SQL_CHECK_LINE', 'Line {line#}: {error}'],
];

/** What a repair of a project's sign-in could not set (project-auth.controller.ts, keycloak-admin.service.ts). */
export const REALM_REPAIR_TEXTS: ScreenTexts = [
  ['REALM_SOCIAL', 'social sign-in: {problem@}'],
  ['REALM_REGISTRATION', 'registration page: not brought in line with the sign-up setting'],
  ['REALM_PASSWORD_MINIMUM', 'password minimum'],
  ['REALM_PROVIDER', '{provider} sign-in'],
  ['REALM_PASSKEYS', 'passkeys'],
  ['REALM_USER_PROFILE', 'user profile: {error}'],
  ['REALM_VERIFY_PROFILE', 'VERIFY_PROFILE: {error}'],
  ['REALM_BROKER_LOGIN', 'first broker login: {error}'],
  ['REALM_IDENTITY_PROVIDERS', 'identity providers: {error}'],
  ['REALM_IDENTITY_PROVIDER', 'identity provider {provider}: {error}'],
  ['REALM_HARDENING', '{client} hardening: {error}'],
];

/** Notices of the integrations (integrations.service.ts). */
export const INTEGRATION_TEXTS: ScreenTexts = [
  ['INTEGRATION_CREDENTIALS_LEFT_OUT', "The service role key and database URLs were not synced: your role cannot reveal this project's credentials."],
];

/** Why a copy of the account's data was not made (account-export.service.ts). */
export const ACCOUNT_EXPORT_TEXTS: ScreenTexts = [['ACCOUNT_EXPORT_FAILED', 'The export could not be made. Please try again.']];

/** The alerts of the operator console about audited actions and restore checks (observability.service.ts, backup-verification.service.ts). */
export const ROOT_ALERT_TEXTS: ScreenTexts = [
  ['ROOT_ALERT_FAILURES', 'Repeated failed privileged actions'],
  ['ROOT_ALERT_FAILURES_DETAIL', '{user@} ({id}) produced {count#} failed privileged actions in the last 10 minutes (denied 401/403, rate-limited 429, server errors 5xx and failed root actions; plain client errors are not counted).'],
  ['ROOT_ALERT_ACTION', 'High-risk ROOT action detected'],
  ['ROOT_ALERT_ACTION_DETAIL', "{action:AUTH_ROLE_UPDATED_TO_ROOT|BILLING_PLAN_DELETED|AUTH_USER_DEACTIVATED} — by {actor@} ({id}) on {resource}. If this was not planned, open the audit log entry and review the actor's role and sessions."],
  ['ROOT_ALERT_ACTION_REPEATED', "{action:AUTH_ROLE_UPDATED_TO_ROOT|BILLING_PLAN_DELETED|AUTH_USER_DEACTIVATED} — by {actor@} ({id}) on {resource}. If this was not planned, open the audit log entry and review the actor's role and sessions. Repeated within the last hour; every action is in the audit log."],
  ['ROOT_ALERT_UNKNOWN_USER', 'Unknown user'],
  ['ROOT_ALERT_NO_CHECKS', 'Backup restore verification is not configured'],
  ['ROOT_ALERT_NO_CHECKS_DETAIL', 'No backup is being proven restorable: {reason}. Set up the restricted replay role and BACKUP_VERIFY_REPLAY_USER on the platform API.'],
  ['ROOT_ALERT_BACKUP', 'A backup could not be restored cleanly'],
  ['ROOT_ALERT_BACKUP_DETAIL', 'Project "{project}" (id {id}): {result} (verification {verification})'],
];

/** The signals of the operator console about Functions (functions-root.service.ts). */
export const FUNCTION_SIGNAL_TEXTS: ScreenTexts = [
  ['FN_SIGNAL_QUOTA', '{calls#} of {limit#} calls this month.'],
  ['FN_SIGNAL_QUOTA_REACHED', '{calls#} of {limit#} calls this month; further calls are refused.'],
  ['FN_SIGNAL_REJECTED', '{count#} refused calls in 24 h (rate limit, quota or auth).'],
  ['FN_SIGNAL_FAILING', '{count#} timeouts or crashes in 24 h.'],
  ['FN_SIGNAL_DEPLOYS', '{count#} deploys in 24 h.'],
  ['FN_SIGNAL_SWITCHED_ON', '{count#} projects switched Functions on in the last hour (many new accounts filling the pool?).'],
  ['FN_SIGNAL_EGRESS', '{count#} outbound requests refused by the egress proxy today (scanning or a blocked host?).'],
  ['FN_SIGNAL_FREE_CAP', '{count#} Free-plan projects with Functions on; the cap is {cap#} (a plan change or a switch made before the cap).'],
];

/** The details of the uptime probes on the reliability page (probe-runner.ts). */
export const PROBE_TEXTS: ScreenTexts = [
  ['PROBE_NO_ANSWER', 'no answer within {ms#} ms'],
  ['PROBE_SLOW', 'slow: {ms#} ms'],
  ['PROBE_STREAM_ENDED', 'stream ended before the ready frame'],
];

/** What the traffic and billing tabs of the operator console say about a source that is not set up or did not answer. */
export const INSIGHT_TEXTS: ScreenTexts = [
  ['INSIGHT_SEARCH_NEEDS_ACCOUNT', 'Set GOOGLE_MARKETING_SERVICE_ACCOUNT_JSON or GOOGLE_MARKETING_SA_JSON_B64 with a service account that has Search Console access.'],
  ['INSIGHT_ANALYTICS_NEEDS_ACCOUNT', 'Set GOOGLE_MARKETING_SERVICE_ACCOUNT_JSON or GOOGLE_MARKETING_SA_JSON_B64 with a service account that has Analytics Viewer on the GA4 property.'],
  ['INSIGHT_SEARCH_NEEDS_SITE', 'Set GOOGLE_SEARCH_CONSOLE_SITE_URL (e.g. https://www.example.com/ or sc-domain:example.com).'],
  ['INSIGHT_ANALYTICS_NEEDS_PROPERTY', 'Set GOOGLE_ANALYTICS_PROPERTY_ID (numeric GA4 property id, e.g. 123456789).'],
  ['INSIGHT_NO_GOOGLE_CLIENT', 'Could not create Google auth client.'],
  ['INSIGHT_SEARCH_NO_ANSWER', 'Search Console did not answer: {error}'],
  ['INSIGHT_NO_COUNTRIES', 'GitHub traffic and npm public APIs do not provide per-country/geographic data.'],
  ['INSIGHT_GITHUB_NEEDS_TOKEN', 'Set GITHUB_INSIGHTS_TOKEN (a PAT with repo scope) to enable clones, views and referrers.'],
  ['INSIGHT_NO_STRIPE', 'Stripe is not configured.'],
];

/**
 * Why a receipt did not reach QuickBooks, as the sync log keeps it (quickbooks.service.ts). The same codes as the
 * refusals of a retry, so the texts are in serverErrors.json.
 */
export const QUICKBOOKS_TEXTS: ScreenTexts = [
  ['QUICKBOOKS_TOKEN_REFUSED', 'QuickBooks token refresh failed: {reason}'],
  ['QUICKBOOKS_NOT_CONNECTED', 'QuickBooks not connected'],
  ['QUICKBOOKS_NOT_CONNECTED', 'QuickBooks is not connected'],
  ['QUICKBOOKS_INVOICE_NOT_FOUND', 'Invoice not found'],
  ['QUICKBOOKS_INVOICE_UNPAID', 'Invoice has no paid amount'],
  ['QUICKBOOKS_NO_RECEIPT', 'QuickBooks response contained no SalesReceipt id'],
  ['QUICKBOOKS_LOOKUP_FAILED', 'Could not check QuickBooks for an existing receipt, so nothing was created: {reason}'],
  ['QUICKBOOKS_ENCRYPTION_KEY', 'QuickBooks is not configured: QB_ENCRYPTION_KEY must be set to a value of at least 16 characters. It is the only thing protecting the stored OAuth tokens and must not be derived from another credential.'],
];
