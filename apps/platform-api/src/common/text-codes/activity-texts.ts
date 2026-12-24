import { FLOW_TEXTS } from './screen-texts';

/**
 * What the activity log of a project says, in the English the API stores: every title, and under it the details it
 * can have. The codes are read from the stored text when a row is listed (`activityCodes` in text-codes.ts), so rows
 * written long ago have one too; a wording that changed keeps its old line here. The dashboard's texts are in
 * serverTexts.json. Written like SERVER_TEXTS in texts.ts; `{name:a|b}` is one of these words, `{name:id=some words}`
 * sends the id instead of the words.
 *
 * A detail is only looked up under its own title. A title without details here has none, or one that is not ours to
 * translate: a name, a path, SQL, the message of a database. A new sentence in a writer goes here and into the
 * catalog; activity-texts.spec.ts reads the writers and fails on one without a code.
 */
type Line = readonly [code: string, text: string];
/** `failure`: why a job stopped (job-failures.ts). `check`: the result of a restore check of a backup. */
export type ActivityDetails = readonly Line[] | 'failure' | 'check';

const SOURCE = '{source:Firestore|PostgreSQL|MongoDB|MySQL|SQL Server|PocketBase|Appwrite|Couchbase}';
const RULE = '{mode:public_read=public-read|authenticated_read=authenticated-read|owner_write=owner-write|owner_only=owner-only}';

const VIA_MCP: Line = ['ACTIVITY_VIA_MCP', 'via MCP'];
const LINE_VIA_MCP: Line = ['ACTIVITY_LINE_VIA_MCP', '{line@!} · via MCP'];
const LIST: Line = ['ACTIVITY_LIST', '{first@!}, {rest@!}'];
/** The end of the second one can be a list of file types. */
const PARTS: Line = ['ACTIVITY_PARTS', '{first@!}; {rest@}'];

const FIELDS: readonly Line[] = [['ACTIVITY_FIELD_COUNT', '{count#} field(s)'], LINE_VIA_MCP];
const DOCUMENT_ID: readonly Line[] = [['ACTIVITY_ID', 'id: {id}']];
const REVEALED: readonly Line[] = [
  ['ACTIVITY_REVEALED', 'Revealed: {fields@!}'],
  LIST,
  ['ACTIVITY_SECRET_DATABASE_PASSWORD', 'dbPassword'],
  ['ACTIVITY_SECRET_READONLY_PASSWORD', 'dbReadonlyPassword'],
  ['ACTIVITY_SECRET_ROLE_PASSWORDS', 'extraRolePasswords'],
  ['ACTIVITY_SECRET_SERVICE_KEY', 'serviceKey'],
];
const BUCKET_LIMITS: readonly Line[] = [
  PARTS,
  ['ACTIVITY_BUCKET_MAX_FILE', 'max {maxBytes%}'],
  ['ACTIVITY_BUCKET_NO_LIMITS', 'no limits'],
];
const ENV_SYNCED: readonly Line[] = [
  ['ACTIVITY_ENV_SYNCED', '{created#} created, {updated#} updated'],
  ['ACTIVITY_ENV_SYNCED_SKIPPED', '{created#} created, {updated#} updated, {skipped#} credential(s) skipped'],
];
const EXPORTED: readonly Line[] = [
  ['ACTIVITY_NOT_INCLUDED', '{file} (not included: {parts@!})'],
  LIST,
  ['ACTIVITY_PART_USERS', 'users and sign-in settings'],
  ['ACTIVITY_PART_FILES', 'stored files'],
  ['ACTIVITY_PART_FILE_COUNT', '{count#} stored file(s)'],
  ['ACTIVITY_PART_SETTINGS', 'project settings'],
];
const IMPORT_AUTO_CANCELLED: readonly Line[] = [
  ['ACTIVITY_IMPORT_STALLED', 'Import was auto-cancelled because it no progress for {minutes#} min. Anything already copied is kept; re-running the import resumes from a clean slate.'],
  ['ACTIVITY_IMPORT_OVERRAN', 'Import was auto-cancelled because it exceeded the {hours#}h ceiling. Anything already copied is kept; re-running the import resumes from a clean slate.'],
  ['ACTIVITY_IMPORT_OVER_TIME', 'Import exceeded runtime limit and was auto-cancelled by health monitor. Please retry the import.'],
  ['ACTIVITY_IMPORT_WORKER_STOPPED', 'A previous import worker instance stopped unexpectedly. This queued import was auto-cancelled and can be retried safely.'],
];
const WOKEN: readonly Line[] = [
  ['ACTIVITY_ACTIVATED_BY_REQUEST_DETAIL', 'It had been deactivated after a long quiet spell and a request arrived, so it was brought back. Nothing was lost while it was deactivated.'],
  ['ACTIVITY_ACTIVATED_BY_FILE_REQUEST_DETAIL', 'It had been deactivated after a long quiet spell and a public storage request arrived, so it was brought back. Nothing was lost while it was deactivated.'],
  ['ACTIVITY_ACTIVATED_BY_REQUEST_DETAIL', 'It was asleep after a long quiet spell and a request arrived, so it was brought back. Nothing was lost while it slept.'],
  // A project a team member had deactivated. The second and third take a plan slot again; a preview branch takes none.
  ['ACTIVITY_REOPENED_BY_REQUEST', 'A team member had deactivated it and a request arrived, so it was activated again.'],
  ['ACTIVITY_REOPENED_BY_REQUEST_COUNTS', 'A team member had deactivated it and a request arrived, so it was activated again. It counts toward the project limit again.'],
  ['ACTIVITY_REOPENED_BY_REQUEST_SLOTS', 'A team member had deactivated it and a request arrived, so it was activated again. It counts toward the project limit again: {used#} of {max#} projects.'],
];
const DEACTIVATED: readonly Line[] = [
  ['ACTIVITY_DEACTIVATED_BY_MEMBER', 'A team member deactivated it from the dashboard. Its API, sign-in, storage and realtime stop answering until a team member activates it again; nothing is deleted.'],
  ['ACTIVITY_DEACTIVATED_UNTIL_REQUEST', 'A team member deactivated it from the dashboard. Its API stops answering until it is activated; nothing is deleted, and a request carrying its key activates it again.'],
  ['ACTIVITY_DEACTIVATED_UNTIL_REQUEST', 'A team member put it to sleep from the dashboard. Its API stops answering until it is woken; nothing is deleted, and a request carrying its key wakes it again.'],
  ...['activating', 'reactivating'].flatMap((verb): Line[] => [
    ['ACTIVITY_DEACTIVATED_IDLE', `No requests for {days#} days. The database, files and users are untouched; ${verb} the project from the dashboard brings it back as it was.`],
    ['ACTIVITY_DEACTIVATED_IDLE_NO_NOTICE', `No requests for {days#} days. The database, files and users are untouched; ${verb} the project from the dashboard brings it back as it was. No notice could be delivered: no reachable owner address.`],
  ]),
];
const RECOVERED: readonly Line[] = [
  ['ACTIVITY_RECOVERED_TO', 'Replayed to {time}'],
  ['ACTIVITY_RECOVERED_TO', 'Recovered to {time}'],
];
/** What the user reads after a point-in-time restore failed: a reason, then what it means for the database. */
export const RECOVERY_FAILED: readonly Line[] = [
  ['RECOVERY_UNCHANGED', '{reason@!} Your database was not changed.'],
  ['RECOVERY_UNCHANGED_NOTIFIED', '{reason@!} Your database was not changed. Our team has been notified.'],
  ['RECOVERY_UNCHANGED_NOTIFIED_LATER', '{reason@!} Your database was not changed. Our team has been notified; please try again later.'],
  ['RECOVERY_UNCHANGED_AGAIN', '{reason@!} Your database was not changed. Please try again in a few minutes.'],
  ['RECOVERY_UNCHANGED_SUPPORT', '{reason@!} Your database was not changed. Please contact support.'],
  ['RECOVERY_NOTIFIED', '{reason@!} Our team has been notified.'],
  ['RECOVERY_TIMED_OUT', 'The restore did not finish within {minutes#} minutes and was stopped.'],
  ['RECOVERY_TIMED_OUT_ROLLED_BACK', 'The restore did not finish within {minutes#} minutes and was stopped. The write was rolled back, so your database was not changed.'],
  ['RECOVERY_INTERRUPTED', 'The restore was interrupted by a platform restart. Your database was not changed. Start it again.'],
  ['RECOVERY_FAILED_WHILE', 'The restore failed while {phase:waiting=waiting to start|preparing|downloading=downloading the backup|replaying=replaying the change log|extracting=extracting your database|restoring=writing into your database|done=finishing}.'],
  ['JOB_PROJECT_NOT_FOUND', 'The project no longer exists.'],
  ['RECOVERY_LOG_NOT_REPLAYED', 'The recovery instance could not replay the change log to that time.'],
  ['RECOVERY_LOG_TOO_SLOW', 'Replaying the change log did not reach the requested time within {minutes#} minutes.'],
  ['RECOVERY_COPY_UNREADABLE', 'Your database could not be read out of the recovered copy.'],
  ['RECOVERY_COPY_UNREADABLE', 'The recovered copy could not be read.'],
  ['RECOVERY_ROLLED_BACK', 'The recovered data could not be written into your database, so the restore was rolled back and your database was not changed.'],
  ['RECOVERY_ROLLED_BACK_REASON', 'The recovered data could not be written into your database, so the restore was rolled back and your database was not changed. {error}'],
  ['RECOVERY_PARTIAL', 'Some objects could not be restored and your database may be partially restored.'],
  ['RECOVERY_PARTIAL_REASON', 'Some objects could not be restored and your database may be partially restored. {error}'],
  ['RECOVERY_PARTIAL_SAVED', 'Some objects could not be restored and your database may be partially restored. A copy of the previous database was saved; contact support to bring it back.'],
  ['RECOVERY_PARTIAL_SAVED_REASON', 'Some objects could not be restored and your database may be partially restored. A copy of the previous database was saved; contact support to bring it back. {error}'],
  ['RECOVERY_UNAVAILABLE', 'Point-in-time recovery is not available on this platform right now.'],
  ['RECOVERY_UNAVAILABLE', 'Point-in-time recovery is temporarily unavailable.'],
  ['RECOVERY_UNAVAILABLE', 'Point-in-time recovery is not available here.'],
  ['RECOVERY_NOT_SET_UP', 'Point-in-time recovery is not fully set up on the platform yet.'],
  ['RECOVERY_NO_BACKUP', 'No base backup precedes that timestamp; choose a later point in time.'],
  ['RECOVERY_NO_BACKUP', 'No backup of the platform precedes that time; choose a later point in time.'],
  ['RECOVERY_NO_CAPACITY', 'There is no capacity to run a point-in-time restore right now.'],
  ['RECOVERY_BUSY', 'Another restore is still using the recovery workspace.'],
  ['RECOVERY_WORKSPACE_FAILED', 'The recovery workspace could not be started.'],
  ['RECOVERY_WORKSPACE_FAILED', 'The platform could not reach its recovery workspace.'],
  ['RECOVERY_LOG_NOT_THERE', 'The archived change log does not reach that time yet. Your database was not changed. Pick an earlier time or try again in a few minutes.'],
  ['RECOVERY_REBUILD_TOO_LONG', 'Rebuilding the database at that time took too long and was stopped.'],
  ['RECOVERY_REBUILD_FAILED', 'The recovery workspace could not rebuild the database at that time.'],
  ['RECOVERY_NOT_AUTOMATIC', "This project's database cannot be recovered automatically."],
  ['RECOVERY_NO_SAFETY_COPY', 'A copy of your current database could not be saved before the restore, so nothing was written.'],
  ['RECOVERY_DATABASE_TOO_NEW', 'This database did not exist yet at that time; choose a later point in time.'],
];
export const BRANCH_NOT_COPIED: readonly Line[] = [
  // Each note ends in a full stop, except the last one, which is about RLS.
  ['BRANCH_COPY_NOTES', '{first@!}.; {rest@!}'],
  ['ACTIVITY_BRANCH_COPY_ERRORS', 'Partial copy: some objects were not copied ({errors}). Objects that depend on an extension missing in the branch are skipped. Auth users, storage, flows and realtime settings are never copied.'],
  ['ACTIVITY_BRANCH_COPY_ERRORS_MORE', 'Partial copy: some objects were not copied ({errors}; and {more#} more). Objects that depend on an extension missing in the branch are skipped. Auth users, storage, flows and realtime settings are never copied.'],
  ['ACTIVITY_BRANCH_COPY_EXTENSIONS', 'Partial copy: {errors@}. Objects that depend on those extensions were not copied. Auth users, storage, flows and realtime settings are never copied.'],
  ['ACTIVITY_BRANCH_RLS_FAILED', 'RLS bootstrap re-apply failed: {error}'],
  ['JOB_DUMP_FAILED', 'pg_dump failed: {reason}'],
  ['ACTIVITY_BRANCH_COPY_TIMED_OUT', 'pg_dump did not finish within {minutes#} minutes'],
  ['ACTIVITY_BRANCH_COPY_TIMED_OUT', 'pg_dump did not finish within {minutes#} minute'],
  ['ACTIVITY_BRANCH_WRITE_TIMED_OUT', 'pg_restore did not finish within {minutes#} minutes'],
  ['ACTIVITY_BRANCH_WRITE_TIMED_OUT', 'pg_restore did not finish within {minutes#} minute'],
  ['ACTIVITY_BRANCH_WRITE_FAILED', 'pg_restore failed: {error}'],
  // What keeps an extension of the parent out of the branch. Several are joined with "; ".
  ['BRANCH_EXTENSIONS_NOT_LISTED', "the parent's extensions could not be listed"],
  ['BRANCH_EXTENSION_UNSUPPORTED', 'extension "{name}" is not installable in a branch'],
  ['BRANCH_EXTENSION_UNSUPPORTED_MORE', 'extension "{name}" is not installable in a branch; {rest@}'],
  ['EXTENSIONS_NEED_ADMIN', 'extensions ({extensions}) need the platform admin login, which does not reach this database'],
  ['BRANCH_EXTENSION_FAILED', 'extension "{name}" could not be created ({error})'],
  ['BRANCH_EXTENSION_FAILED_MORE', 'extension "{name}" could not be created ({error}); {rest@}'],
  ['BRANCH_EXTENSIONS_FAILED', 'extensions ({names}) could not be created: {error}'],
];

export const ACTIVITY_TEXTS: readonly (readonly [code: string, title: string, details?: ActivityDetails])[] = [
  // SQL
  ['ACTIVITY_SQL_RAN', 'SQL executed ({ms#}ms)'],
  ['ACTIVITY_SQL_RAN_ROWS', 'SQL executed ({rows#} rows, {ms#}ms)'],
  ['ACTIVITY_SQL_RAN_ROWS', 'SQL executed ({rows#} row, {ms#}ms)'],
  ['ACTIVITY_SQL_RAN_STATEMENTS', 'SQL executed ({statements#} statements, {rows#} rows, {ms#}ms)'],
  ['ACTIVITY_SQL_RAN_STATEMENTS', 'SQL executed ({statements#} statements, {rows#} row, {ms#}ms)'],
  ['ACTIVITY_SQL_RAN_SEPARATELY', 'SQL executed separately ({done#} of {total#} statements succeeded, {ms#}ms)'],
  ['ACTIVITY_SQL_RAN_SEPARATELY_SKIPPED', 'SQL executed separately ({done#} of {total#} statements succeeded, {skipped#} skipped by the SQL guard, {ms#}ms)'],
  ['ACTIVITY_SQL_FAILED', 'SQL execution failed'],
  ['ACTIVITY_QUERY_RAN', 'Data query executed ({rows#} rows, {ms#}ms)'],
  ['ACTIVITY_QUERY_RAN', 'Data query executed ({rows#} row, {ms#}ms)'],
  ['ACTIVITY_QUERY_FAILED', 'Data query failed'],
  ['ACTIVITY_MIGRATIONS_APPLIED', 'Applied {done#} of {total#} migration file(s) from {repo}', [['ACTIVITY_PATH_ON_BRANCH', '{path} on {branch}']]],
  ['ACTIVITY_MIGRATION_APPLIED', 'Migration applied: {name}', [VIA_MCP]],
  ['ACTIVITY_MIGRATION_ROLLED_BACK', 'Migration rolled back: {name}', [VIA_MCP]],

  // Tables and rows
  ['ACTIVITY_TABLE_CREATED', 'Table created: {table}', [['ACTIVITY_COLUMN_COUNT', '{count#} columns']]],
  ['ACTIVITY_TABLE_DROPPED', 'Table dropped: {table}'],
  ['ACTIVITY_TABLE_RENAMED', 'Table renamed: {table} -> {name}'],
  ['ACTIVITY_ROW_INSERTED', 'Row inserted: {table}', FIELDS],
  ['ACTIVITY_ROW_UPDATED', 'Row updated: {table}', [
    ['ACTIVITY_ROW_CHANGED', 'PK: {key} | Changed: {count#} field(s)'],
    ['ACTIVITY_FIELDS_CHANGED', 'Changed: {count#} field(s)'],
    LINE_VIA_MCP,
  ]],
  ['ACTIVITY_ROW_DELETED', 'Row deleted: {table}', [['ACTIVITY_ROW_KEY', 'PK: {key}'], VIA_MCP]],
  ['ACTIVITY_DUPLICATES_REMOVED', 'Duplicates removed: {table}', [
    ['ACTIVITY_ROWS_DEDUPLICATED', '{count#} row(s) deleted · keys: {columns}'],
    ['ACTIVITY_ROWS_DEDUPLICATED_MORE', '{count#} row(s) deleted · keys: {columns} · more may remain (run again)'],
  ]],
  ['ACTIVITY_COLUMN_ADDED', 'Column added: {column}'],
  ['ACTIVITY_COLUMN_UPDATED', 'Column updated: {column}'],
  ['ACTIVITY_COLUMN_DELETED', 'Column deleted: {column}'],
  ['ACTIVITY_FOREIGN_KEY_ADDED', 'Foreign key added: {column}'],
  ['ACTIVITY_FOREIGN_KEY_REMOVED', 'Foreign key removed: {table}'],
  ['ACTIVITY_INDEX_CREATED', 'Index created'],
  ['ACTIVITY_INDEX_DROPPED', 'Index dropped'],
  ['ACTIVITY_TRIGGER_CREATED', 'Trigger created', [['ACTIVITY_TRIGGER_ON_TABLE', '{trigger} on {table}']]],
  ['ACTIVITY_TRIGGER_DROPPED', 'Trigger dropped', [['ACTIVITY_TRIGGER_ON_TABLE', '{trigger} on {table}']]],
  ['ACTIVITY_DATABASE_FUNCTION_CREATED', 'Database function created'],
  ['ACTIVITY_DATABASE_FUNCTION_DROPPED', 'Database function dropped'],
  ['ACTIVITY_EXTENSION_ENABLED', 'Extension enabled'],
  ['ACTIVITY_EXTENSION_DISABLED', 'Extension disabled'],
  ['ACTIVITY_EXTENSIONS_INSTALLED', 'Default extensions installed', [['ACTIVITY_NONE', 'none']]],
  ['ACTIVITY_TABLE_RLS_ON', 'Row-level security enabled'],
  ['ACTIVITY_TABLE_RLS_OFF', 'Row-level security disabled'],
  ['ACTIVITY_POLICY_CREATED', 'Policy created'],
  ['ACTIVITY_POLICY_UPDATED', 'Policy updated'],
  ['ACTIVITY_POLICY_DROPPED', 'Policy dropped'],
  ['ACTIVITY_UID_AS_UUID', 'auth.uid() switched to uuid', [['ACTIVITY_UID_RETURNS_UUID', 'auth.uid() now returns uuid']]],
  ['ACTIVITY_PRIMARY_KEYS_ADDED', 'Primary keys added after import'],
  ['ACTIVITY_STARTER_TABLES', 'Starter tables created: {tables}'],
  ['ACTIVITY_STARTER_TABLES_FAILED', 'Starter tables could not be created', [
    ['ACTIVITY_STARTER_TABLES_MISSING', 'The project is ready but empty. Create the tables from the SQL editor.'],
  ]],

  // Collections
  ['ACTIVITY_COLLECTION_CREATED', 'Collection created: {collection}'],
  ['ACTIVITY_COLLECTION_DROPPED', 'Collection dropped: {collection}'],
  ['ACTIVITY_DOCUMENTS_INSERTED', 'Document(s) inserted: {collection}', [['ACTIVITY_DOCUMENT_COUNT', '{count#} document(s)']]],
  ['ACTIVITY_DOCUMENT_UPDATED', 'Document updated: {collection}', DOCUMENT_ID],
  ['ACTIVITY_DOCUMENT_REPLACED', 'Document replaced: {collection}', DOCUMENT_ID],
  ['ACTIVITY_DOCUMENT_DELETED', 'Document deleted: {collection}', DOCUMENT_ID],
  ['ACTIVITY_DOCUMENTS_DELETED', 'Bulk delete: {collection}', [['ACTIVITY_DELETED_DOCUMENT_COUNT', '{count#} document(s) deleted']]],

  // Storage
  ['ACTIVITY_BUCKET_CREATED', 'Storage bucket created: {bucket}', [
    ['ACTIVITY_BUCKET_PUBLIC', 'Public bucket'],
    ['ACTIVITY_BUCKET_PRIVATE', 'Private bucket'],
    ['ACTIVITY_BUCKET_RULE', `access rule ${RULE}`],
    ...BUCKET_LIMITS,
    LINE_VIA_MCP,
  ]],
  ['ACTIVITY_BUCKET_DELETED', 'Storage bucket deleted: {bucket}', [VIA_MCP]],
  ['ACTIVITY_BUCKET_VISIBILITY', 'Storage bucket visibility updated: {bucket}', [
    ['ACTIVITY_SET_PUBLIC', 'Set public'],
    ['ACTIVITY_SET_PRIVATE', 'Set private'],
  ]],
  ['ACTIVITY_BUCKET_LIMITS', 'Storage bucket limits updated: {bucket}', BUCKET_LIMITS],
  ['ACTIVITY_RULE_SET', 'Storage access rule set: {bucket}', [
    ['ACTIVITY_RULE_MODE', RULE],
    ['ACTIVITY_RULE_MODE_PREFIX', `${RULE} (prefix "{prefix}")`],
  ]],
  ['ACTIVITY_RULE_REMOVED', 'Storage access rule removed: {bucket}', [
    ['ACTIVITY_PREFIX', 'prefix "{prefix}"'],
    ['ACTIVITY_WHOLE_BUCKET', 'whole bucket'],
  ]],
  ['ACTIVITY_FOLDER_CREATED', 'Storage folder created: {bucket}'],
  ['ACTIVITY_FILES_MOVED', 'Storage items moved: {bucket}', [['ACTIVITY_MOVED_TO', '{count#} item(s) → {folder}']]],
  ['ACTIVITY_FILE_RENAMED', 'Storage item renamed: {bucket}'],
  ['ACTIVITY_FILE_UPLOADED', 'Storage object uploaded: {bucket}'],
  ['ACTIVITY_FILES_DELETED', 'Storage object(s) deleted: {bucket}', [['ACTIVITY_PATH_COUNT', '{count#} path(s)']]],
  ['ACTIVITY_S3_KEY_CREATED', 'S3 access key created: {name}'],
  ['ACTIVITY_S3_KEY_REVOKED', 'S3 access key revoked: {name}'],

  // Users and sign-in
  ['ACTIVITY_USER_CREATED', 'Auth user created: {user}'],
  ['ACTIVITY_USER_UPDATED', 'Auth user updated: {user}'],
  ['ACTIVITY_USER_DELETED', 'Auth user deleted: {user}'],
  ['ACTIVITY_USER_PASSWORD_RESET', 'Auth user password reset: {user}'],
  ['ACTIVITY_USER_SIGNED_OUT', 'Auth user signed out of all sessions: {user}'],
  ['ACTIVITY_SESSION_REVOKED', 'Auth session revoked', [['ACTIVITY_SESSION', 'session {session}']]],
  ['ACTIVITY_USER_SESSION_REVOKED', 'Auth session revoked: {user}', [['ACTIVITY_SESSION', 'session {session}']]],
  ['ACTIVITY_RECOVERY_MAIL_SENT', 'Password recovery email sent: {user}'],
  ['ACTIVITY_VERIFICATION_MAIL_SENT', 'Verification email sent: {user}'],
  ['ACTIVITY_MFA_REQUIRED', 'MFA enrollment required: {user}'],
  ['ACTIVITY_MFA_CLEARED', 'MFA enrollment cleared: {user}'],
  ['ACTIVITY_MFA_RESET', 'MFA authenticator reset: {user}'],
  ['ACTIVITY_MFA_FACTOR_REMOVED', 'MFA factor removed: {user}'],
  ['ACTIVITY_ANONYMOUS_PURGED', 'Anonymous users purged: {count#}', [['ACTIVITY_OLDER_THAN', 'older than {days#} days']]],
  ['ACTIVITY_AUTH_POLICIES', 'Authentication policies updated'],
  ['ACTIVITY_AUTH_CONFIG', 'Auth / email configuration updated', [['ACTIVITY_SETTINGS', 'Fields: {fields}']]],
  ...(['on', 'off'] as const).flatMap((state) => [
    [`ACTIVITY_PASSKEYS_${state === 'on' ? 'ON' : 'OFF'}`, `Passkeys turned ${state}`, [['ACTIVITY_SETTINGS', 'Fields: {fields}']]] as const,
    [`ACTIVITY_PASSKEYS_${state === 'on' ? 'ON' : 'OFF'}_AND_MORE`, `Passkeys turned ${state} (with other auth settings)`, [['ACTIVITY_SETTINGS', 'Fields: {fields}']]] as const,
  ]),
  ['ACTIVITY_OAUTH_PROVIDER', 'OAuth provider updated: {provider}', [['ACTIVITY_ENABLED', 'Enabled'], ['ACTIVITY_DISABLED', 'Disabled']]],
  ['ACTIVITY_REALM_RECREATED', 'Authentication realm re-provisioned', [
    ['ACTIVITY_REALM_REPLACED', 'Realm "{realm}" was unhealthy; project repointed to fresh realm "{newRealm}"'],
  ]],
  ['ACTIVITY_REALM_REPAIRED', 'Authentication realm repaired', [['ACTIVITY_REALM_SET_UP_AGAIN', 'Realm "{realm}" was re-provisioned']]],
  ['ACTIVITY_AUTH_RECREATED', 'Authentication recreated', [
    ['ACTIVITY_AUTH_RECREATED_DETAIL', 'Project reactivated. Authentication was recreated; previous users and settings could not be restored.'],
  ]],

  // The project
  ['ACTIVITY_PROJECT_CREATED_NOSQL', 'Project created: {name} (NoSQL)'],
  ['ACTIVITY_PROJECT_CREATED_RELATIONAL', 'Project created: {name} (Relational)'],
  ['ACTIVITY_PROJECT_UPDATED', 'Project updated', [
    ['ACTIVITY_CHANGED', 'Changed: {fields@!}'],
    LIST,
    ['ACTIVITY_FIELD_NAME', 'name'],
    ['ACTIVITY_FIELD_DESCRIPTION', 'description'],
    ['ACTIVITY_FIELD_FOLDER', 'folder'],
    ['ACTIVITY_FIELD_TAGS', 'tags'],
  ]],
  ['ACTIVITY_PROJECT_MOVED_TEAM', 'Project moved to another team', [['ACTIVITY_FROM_TEAM_TO', 'From team {from} to {to}']]],
  ['ACTIVITY_PROJECT_TRASHED', 'Project moved to trash'],
  ['ACTIVITY_PROJECT_RESTORED', 'Project restored from trash'],
  ['ACTIVITY_PROJECT_REMOVAL_FAILED', 'Permanent removal failed; it is retried'],
  ['ACTIVITY_PROJECT_REACTIVATED', 'Project reactivated'],
  ['ACTIVITY_PROJECT_REACTIVATION_FAILED', 'Reactivation failed', [
    ['ACTIVITY_SIGN_IN_NOT_ENABLED', 'Could not re-enable sign-in for this project; nothing was changed'],
  ]],
  ['ACTIVITY_PROJECT_DEACTIVATED', 'Project deactivated', DEACTIVATED],
  ['ACTIVITY_PROJECT_DEACTIVATED', 'Project put to sleep', DEACTIVATED],
  ['ACTIVITY_PROJECT_ACTIVATED_BY_REQUEST', 'Project activated by a request', WOKEN],
  ['ACTIVITY_PROJECT_ACTIVATED_BY_REQUEST', 'Project woken by a request', WOKEN],
  ['ACTIVITY_IDLE_WARNING', 'Idle warning sent', [
    ['ACTIVITY_IDLE_WARNING_DETAIL', 'No requests for {days#} days; the project is deactivated in {left#} unless it is used.'],
    ['ACTIVITY_IDLE_WARNING_DETAIL', 'No requests for {days#} days; the project sleeps in {left#} unless it is used.'],
  ]],
  ['ACTIVITY_CREDENTIALS_REVEALED', 'Connection credentials revealed', REVEALED],
  ['ACTIVITY_SERVICE_KEY_REVEALED', 'Service key revealed', REVEALED],
  ['ACTIVITY_DATABASE_PASSWORD_ROTATED', 'Database password rotated'],
  ['ACTIVITY_READONLY_ROLE_CREATED', 'Read-only database role created'],
  ['ACTIVITY_READONLY_ROLE_REPAIRED', 'Read-only database role repaired'],
  ['ACTIVITY_READONLY_ROLE_REMOVED', 'Read-only database role removed'],
  ['ACTIVITY_READONLY_PASSWORD_ROTATED', 'Read-only database password rotated'],
  // {role}: its label, and in later rows the real name in brackets behind it.
  ['ACTIVITY_ROLE_CREATED', 'Extra database role created: {role}'],
  ['ACTIVITY_ROLE_UPDATED', 'Extra database role updated: {role}'],
  ['ACTIVITY_ROLE_REMOVED', 'Extra database role removed: {role}'],
  ['ACTIVITY_ROLE_PASSWORD_ROTATED', 'Extra database role password rotated: {role}'],
  ['ACTIVITY_GROUP_ROLE_CREATED', 'Database group role created: {role}'],
  ['ACTIVITY_ROLE_PREFIX', 'Database role prefix set: {prefix}'],
  ['ACTIVITY_POOLER_LIMIT', 'Pooler connection limit set to {limit#}'],
  ['ACTIVITY_POOLER_LIMIT_DEFAULT', 'Pooler connection limit reset to plan default'],
  ['ACTIVITY_DATA_ACCESS', 'Data access settings changed', [
    LIST,
    ['ACTIVITY_DATA_API_ON', 'Data API enabled'],
    ['ACTIVITY_DATA_API_OFF', 'Data API disabled'],
    ['ACTIVITY_GRANTS_ON', 'automatic grants on new tables on'],
    ['ACTIVITY_GRANTS_OFF', 'automatic grants on new tables off'],
    ['ACTIVITY_RLS_ON', 'RLS on new tables on'],
    ['ACTIVITY_RLS_OFF', 'RLS on new tables off'],
  ]],
  ['ACTIVITY_GRANTS_TIGHTENED', 'Table grants tightened', [
    ['ACTIVITY_GRANTS_TIGHTENED_DETAIL', 'anon and authenticated no longer hold the table privileges row-level security does not govern'],
  ]],
  ['ACTIVITY_REST_SCHEMAS', 'Exposed REST schemas changed', [['ACTIVITY_PUBLIC_ONLY', 'public only']]],
  ['ACTIVITY_REST_FORMATS_POSTGREST', 'REST value formats set to PostgREST'],
  ['ACTIVITY_REST_FORMATS_DEFAULT', 'REST value formats set to the default'],
  ['ACTIVITY_CSV_GUARD_ON', 'CSV formula protection turned on'],
  ['ACTIVITY_CSV_GUARD_OFF', 'CSV formula protection turned off'],
  ['ACTIVITY_INFRASTRUCTURE_RESTORED', 'Missing infrastructure restored', [
    ['ACTIVITY_DATABASE_SET_UP', 'database, database user, row-level security bootstrap'],
    ['ACTIVITY_REALM_SET_UP', 'authentication realm, anon and service clients; the project API keys were reissued'],
    ['ACTIVITY_DATABASE_AND_REALM_SET_UP', 'database, database user, row-level security bootstrap, authentication realm, anon and service clients; the project API keys were reissued'],
  ]],
  ['ACTIVITY_DOMAIN_ADDED', 'Custom domain {domain} added'],
  ['ACTIVITY_DOMAIN_REMOVED', 'Custom domain {domain} removed'],
  ['ACTIVITY_DOMAIN_RELEASED', 'Custom domain {domain} released: it was never verified'],
  ['ACTIVITY_DOMAIN_STATUS', 'Custom domain {domain}: {status:pending_dns|verified|issuing|active|failed}'],

  // Preview branches
  ['ACTIVITY_BRANCH_CREATED', 'Preview branch "{branch}" created', [
    ['ACTIVITY_BRANCH_COPYING_ALL', 'Schema and data are being copied from this project'],
    ['ACTIVITY_BRANCH_COPYING_SCHEMA', 'Schema is being copied from this project'],
  ]],
  ['ACTIVITY_BRANCH_RESET', 'Preview branch "{branch}" reset from this project', [
    ['ACTIVITY_BRANCH_RESET_DETAIL', 'The previous branch is in the trash; the new one is being copied'],
  ]],
  ['ACTIVITY_BRANCH_TRASHED', 'Preview branch "{branch}" moved to trash'],
  ['ACTIVITY_BRANCH_READY', 'Preview branch populated from its parent', [
    ['ACTIVITY_BRANCH_COPIED_ALL', 'Schema and data copied'],
    ['ACTIVITY_BRANCH_COPIED_SCHEMA', 'Schema copied'],
    ...BRANCH_NOT_COPIED,
  ]],
  ['ACTIVITY_BRANCH_PARTIAL', 'Preview branch populated partially', BRANCH_NOT_COPIED],
  ['ACTIVITY_BRANCH_FAILED', 'Preview branch population failed', BRANCH_NOT_COPIED],

  // Import, migration, export, backup
  ['ACTIVITY_DATA_IMPORT_STARTED', 'Data import started → {table}', [
    ['ACTIVITY_DATA_IMPORT_PLAN', '{format} · {file} → {table} ({target:existing|new}, {conflict:skip|update|fail})'],
  ]],
  ['ACTIVITY_DATA_IMPORT_STARTED_FILES', 'Data import started ({files#} files) → {table}', [
    ['ACTIVITY_DATA_IMPORT_PLAN', '{format} · {file} → {table} ({target:existing|new}, {conflict:skip|update|fail})'],
  ]],
  ['ACTIVITY_DATA_IMPORTED', 'Data import: {file}', [
    ['ACTIVITY_ROWS_IMPORTED', '{count#} rows inserted into {table} — {bad#} bad rows.'],
    ['ACTIVITY_ROWS_IMPORTED', '{count#} rows into {table} — {bad#} bad rows.'],
    ['ACTIVITY_ROWS_IMPORTED_UPDATED', '{count#} rows inserted, {updated#} updated into {table} — {bad#} bad rows.'],
  ]],
  ['ACTIVITY_DATA_IMPORT_FAILED', 'Data import failed: {file}', 'failure'],
  ['ACTIVITY_SUPABASE_IMPORTED', 'Supabase import completed', [
    ['ACTIVITY_SUPABASE_IMPORTED_DETAIL', '{tables#} tables, {rows#} rows; {users#} users; {buckets#} buckets, {files#} objects.'],
  ]],
  ['ACTIVITY_SUPABASE_SYNCED', 'Supabase sync completed', [
    ['ACTIVITY_SUPABASE_SYNCED_DETAIL', '{rows#} row(s) across {tables#} table(s); {users#} user(s); {files#} file(s).'],
  ]],
  ['ACTIVITY_SUPABASE_FAILED', 'Supabase import failed', 'failure'],
  ['ACTIVITY_SUPABASE_CANCELLED', 'Supabase import cancelled', [['ACTIVITY_IMPORT_CANCELLED_DETAIL', 'Import was cancelled before completion.']]],
  ['ACTIVITY_SUPABASE_AUTO_CANCELLED', 'Supabase import auto-cancelled', IMPORT_AUTO_CANCELLED],
  ['ACTIVITY_MIGRATED', `${SOURCE} migration completed`, [
    ['ACTIVITY_MIGRATED_DOCUMENTS', '{rows#} document(s) in {tables#} collection(s); realtime on for each.'],
    ['ACTIVITY_MIGRATED_ROWS', '{rows#} row(s) in {tables#} table(s).'],
    ['ACTIVITY_MIGRATED_ROWS', '{rows#} record(s) in {tables#} table(s).'],
  ]],
  ['ACTIVITY_MIGRATION_FAILED', `${SOURCE} migration failed`, 'failure'],
  ['ACTIVITY_MIGRATION_CANCELLED', `${SOURCE} migration cancelled`, [
    ['ACTIVITY_MIGRATION_CANCELLED_DELETED', 'The migration was cancelled before completion. The new project and the data copied into it are deleted.'],
    ['ACTIVITY_MIGRATION_CANCELLED_DELETED', 'The migration was cancelled before completion. The new project and the documents copied into it are deleted.'],
    ['ACTIVITY_MIGRATION_CANCELLED_KEPT', 'The migration was cancelled before completion. The project is kept; documents copied before the cancel stay in it.'],
  ]],
  ['ACTIVITY_MIGRATION_AUTO_CANCELLED', `${SOURCE} migration auto-cancelled`, IMPORT_AUTO_CANCELLED],
  ['ACTIVITY_ZIP_IMPORTED', 'Project ZIP imported', [['ACTIVITY_WARNING_COUNT', '{count#} warning(s)']]],
  ['ACTIVITY_EXPORT_STARTED', 'Project export started', [
    ['ACTIVITY_INCLUDING', 'Including: {parts@!}'],
    LIST,
    ['ACTIVITY_PART_DATABASE', 'database'],
    ['ACTIVITY_PART_AUTH', 'auth'],
    ['ACTIVITY_PART_STORAGE', 'storage'],
    ['ACTIVITY_PART_CONFIG', 'config'],
    ['ACTIVITY_PART_NOTHING', 'nothing'],
  ]],
  ['ACTIVITY_EXPORTED', 'Project export completed', EXPORTED],
  ['ACTIVITY_EXPORT_FAILED', 'Project export failed', 'failure'],
  ['ACTIVITY_BACKED_UP', 'Daily auto-backup completed', EXPORTED],
  ['ACTIVITY_BACKUP_FAILED', 'Daily auto-backup failed', 'failure'],
  ['ACTIVITY_BACKUP_COPIED', 'Daily auto-backup copied off-site'],
  ['ACTIVITY_BACKUP_DELETED', 'Backup deleted: {file}'],
  ['ACTIVITY_BACKUP_VERIFIED', 'Backup restore verified', 'check'],
  ['ACTIVITY_BACKUP_CHECK_FAILED', 'Backup restore verification failed', 'check'],
  ['ACTIVITY_BACKUP_CHECK_SKIPPED', 'Backup restore verification skipped', 'check'],
  ['ACTIVITY_DATABASE_RECOVERED', 'Database recovered to a point in time', RECOVERED],
  ['ACTIVITY_DATABASE_RECOVERED', 'Database restored to a point in time', RECOVERED],
  ['ACTIVITY_RECOVERY_FAILED', 'Point-in-time recovery failed', RECOVERY_FAILED],

  // Integrations
  ['ACTIVITY_GITHUB_CONNECTED', 'GitHub connected'],
  ['ACTIVITY_GITHUB_DISCONNECTED', 'GitHub disconnected'],
  ['ACTIVITY_VERCEL_CONNECTED', 'Vercel connected', [['ACTIVITY_VERCEL_PROJECT', 'Vercel project {project}']]],
  ['ACTIVITY_VERCEL_DISCONNECTED', 'Vercel disconnected'],
  ['ACTIVITY_VERCEL_SYNCED', 'Vercel env vars synced', ENV_SYNCED],
  ['ACTIVITY_BUILDFYIO_CONNECTED', 'Buildfyio connected', [
    ['ACTIVITY_BUILDFYIO_PROJECT', 'Buildfyio project {project}'],
    ['ACTIVITY_BUILDFYIO_PROJECT_TEAM', 'Buildfyio project {project} (team connection)'],
  ]],
  ['ACTIVITY_BUILDFYIO_DISCONNECTED', 'Buildfyio disconnected'],
  ['ACTIVITY_BUILDFYIO_SYNCED', 'Buildfyio env vars synced', ENV_SYNCED],

  // Flows, functions, embeddings, agents
  ['ACTIVITY_FLOW_CREATED', 'Flow created: {flow}'],
  ['ACTIVITY_FLOW_UPDATED', 'Flow updated: {flow}'],
  ['ACTIVITY_FLOW_DELETED', 'Flow deleted: {flow}'],
  ['ACTIVITY_FLOW_ENABLED', 'Flow enabled: {flow}'],
  ['ACTIVITY_FLOW_DISABLED', 'Flow disabled: {flow}'],
  ['ACTIVITY_FLOW_RUN_STARTED', 'Flow run started ({run})'],
  // {flow}: its name and the id of the run in brackets.
  ['ACTIVITY_FLOW_RUN_SUCCEEDED', 'Flow run succeeded: {flow}'],
  ['ACTIVITY_FLOW_RUN_FAILED', 'Flow run failed: {flow}', FLOW_TEXTS],
  ['ACTIVITY_FUNCTION_DEPLOYED', 'Function deployed: {function}'],
  ['ACTIVITY_FUNCTION_DEPLOY_FAILED', 'Function deployed: {function} (failed)'],
  ['ACTIVITY_FUNCTION_ACTIVATED', 'Function version activated: {function}'],
  ['ACTIVITY_FUNCTION_DELETED', 'Function deleted: {function}'],
  ['ACTIVITY_FUNCTION_TRIGGER_ADDED', 'Function trigger added: {function}'],
  ['ACTIVITY_FUNCTION_TRIGGER_CHANGED', 'Function trigger changed: {function}'],
  ['ACTIVITY_FUNCTION_TRIGGER_REMOVED', 'Function trigger removed: {function}'],
  ['ACTIVITY_FUNCTION_SCHEDULE_ADDED', 'Function schedule added: {function}'],
  ['ACTIVITY_FUNCTION_SCHEDULE_CHANGED', 'Function schedule changed: {function}'],
  ['ACTIVITY_FUNCTION_SCHEDULE_REMOVED', 'Function schedule removed: {function}'],
  ['ACTIVITY_FUNCTIONS_ON', 'Functions turned on'],
  ['ACTIVITY_FUNCTIONS_OFF', 'Functions turned off'],
  ['ACTIVITY_FUNCTIONS_SUSPENDED', 'Functions suspended'],
  ['ACTIVITY_FUNCTIONS_UNSUSPENDED', 'Functions unsuspended'],
  ['ACTIVITY_FUNCTIONS_EGRESS', 'Function egress allow-list changed'],
  ['ACTIVITY_FUNCTIONS_DATABASE_ON', 'Function database access turned on'],
  ['ACTIVITY_FUNCTIONS_DATABASE_OFF', 'Function database access turned off'],
  ['ACTIVITY_FUNCTION_SECRET_SET', 'Function secret set'],
  ['ACTIVITY_FUNCTION_SECRET_REMOVED', 'Function secret removed'],
  ['ACTIVITY_PGVECTOR_ON', 'pgvector enabled'],
  ['ACTIVITY_PGVECTOR_OFF', 'pgvector disabled'],
  ['ACTIVITY_PGVECTOR_OFF_REMOVED', 'pgvector disabled, embedding tables removed'],
  ['ACTIVITY_EMBEDDING_KEY_SET', 'Embedding API key set'],
  ['ACTIVITY_EMBEDDING_KEY_CLEARED', 'Embedding API key cleared'],
  // {provider}: and the model in brackets.
  ['ACTIVITY_EMBEDDING_PROVIDER', 'Embedding provider set to {provider}'],
  ['ACTIVITY_EMBEDDING_PROVIDER_DEFAULT', 'Embedding provider set to platform default'],
  ['ACTIVITY_EMBEDDING_PROVIDER_DEFAULT_MODEL', 'Embedding provider set to platform default ({model})'],
  ['ACTIVITY_RAG_REGISTERED', 'RAG document registered: {document}'],
  ['ACTIVITY_RAG_INDEXED', 'RAG document indexed: {document}'],
  ['ACTIVITY_RAG_REINDEX', 'RAG reindex requested for project'],
  ['ACTIVITY_RAG_REINDEX_DOCUMENT', 'RAG reindex requested for document {document}'],
  ['ACTIVITY_AGENT_CREATED', 'Agent "{agent}" created'],
  ['ACTIVITY_AGENT_RAN', 'Agent "{agent}" run completed'],
  ['ACTIVITY_THREAD_CREATED', 'Thread created'],
  ['ACTIVITY_MESSAGE_ADDED', 'Message added'],
];
