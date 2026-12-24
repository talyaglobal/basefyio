import { FUNCTION_SIGNAL_TEXTS, INSIGHT_TEXTS, PROBE_TEXTS, QUICKBOOKS_TEXTS, ROOT_ALERT_TEXTS } from './screen-texts';
import { restoreCheckCode, textCode, textCodeIn, type TextCode, type TextCodes } from './text-codes';

/**
 * The English lines the operator console shows that the API writes: platform alerts, what fills the disk, capacity
 * advice, automatic incidents. Written like SERVER_TEXTS in texts.ts, with their texts in the dashboard's
 * serverTexts.json. A table of its own, so that a line of the console is never taken for one of a report.
 *
 * An alert is stored as English text and gets its codes when it is read, so older alerts have them too. Not here, and
 * shown in English: what another program said, the payment-provider alerts of Payfyio, and the events the storage
 * autopilot writes on its host.
 */
export const CONSOLE_TEXTS: readonly (readonly [code: string, text: string])[] = [
  ['ALERT_NAMES_MORE', '{names} and {count#} more'],

  // Conditions of the disks and the storage autopilot (platform-alerts.service.ts)
  ['ALERT_DISK_FULL', '{disk@!} at {percent}%'],
  ['ALERT_DISK_FULL_DETAIL', '{freeBytes%} free, past the {limit}% critical threshold.'],
  ['ALERT_AUTOPILOT_MISSING', 'Storage autopilot is not reporting'],
  ['ALERT_AUTOPILOT_MISSING_DETAIL', 'The host has never written an autopilot status, so the data volume will not grow by itself.'],
  ['ALERT_AUTOPILOT_SILENT', 'Storage autopilot is silent'],
  ['ALERT_AUTOPILOT_SILENT_FOR', 'Storage autopilot silent for {minutes#} minutes'],
  ['ALERT_AUTOPILOT_SILENT_DETAIL', 'It normally reports every minute. Until it runs again the data volume will not grow by itself.'],
  ['ALERT_GROWTH_OFF', 'Automatic volume growth is off'],
  ['ALERT_GROWTH_OFF_DETAIL', 'No Hetzner Cloud API token is configured on the host, so a filling data volume can only be grown by hand.'],
  ['ALERT_GROWTH_FAILING', 'Automatic volume growth is failing'],
  ['ALERT_GROWTH_FAILING_DETAIL', "Hetzner rejected the autopilot's API token: {error}."],
  ['ALERT_GROWTH_CEILING', 'Data volume is at its automatic growth ceiling'],
  ['ALERT_GROWTH_CEILING_DETAIL', 'It will not grow past {size#} GB without a higher MAX_SIZE_GB.'],
  ['ALERT_AUTOPILOT_PROBLEM', 'Storage autopilot reported a problem'],

  // Projects, backups, payments (platform-health.service.ts, payment-probe.service.ts)
  ['ALERT_DATABASE_MISSING', '{count#} live project has no database: {names@}'],
  ['ALERT_DATABASE_MISSING', '{count#} live projects have no database: {names@}'],
  ['ALERT_DATABASE_MISSING_DETAIL', 'These projects are ACTIVE or PAUSED but the database their record names does not exist on the cluster, so every request against them fails and nothing can be backed up: {names@}. Either finish provisioning them or move them out of the live statuses.'],
  ['ALERT_INSTANCE_DATABASE_MISSING', '{count#} project has no database on its dedicated instance: {names@}'],
  ['ALERT_INSTANCE_DATABASE_MISSING', '{count#} projects have no database on its dedicated instance: {names@}'],
  ['ALERT_INSTANCE_DATABASE_MISSING_DETAIL', 'The instance answers but the database the record names is not on it: {names@}.'],
  ['ALERT_INSTANCE_DOWN', '{count#} dedicated database instance does not answer: {names@}'],
  ['ALERT_INSTANCE_DOWN', '{count#} dedicated database instances do not answer: {names@}'],
  ['ALERT_INSTANCE_DOWN_DETAIL', 'These ACTIVE projects run on their own instance and it refused or timed out: {names@}.'],
  ['ALERT_REALM_MISSING', '{count#} live project has no authentication realm: {names@}'],
  ['ALERT_REALM_MISSING', '{count#} live projects have no authentication realm: {names@}'],
  ['ALERT_REALM_MISSING_DETAIL', 'Keycloak does not serve the realm these projects name, so sign-in on them returns 404: {names@}. If a realm exists in the database but is not served, suspect the realm lookup index before recreating anything.'],
  ['ALERT_BACKUP_FAILING', 'Nightly backup has failed {nights#}+ nights running for {count#} project: {names@}'],
  ['ALERT_BACKUP_FAILING', 'Nightly backup has failed {nights#}+ nights running for {count#} projects: {names@}'],
  ['ALERT_BACKUP_FAILING_DETAIL', "No recoverable copy is being produced for: {names@}. The worst has failed {failed#} of the last {nights#} nights. Each failure is recorded in the project's activity log with the reason."],
  ['ALERT_BACKUP_NOT_RUN', 'The nightly backup did not run: no result for any of {count#} project'],
  ['ALERT_BACKUP_NOT_RUN', 'The nightly backup did not run: no result for any of {count#} projects'],
  ['ALERT_BACKUP_NOT_RUN_DETAIL', 'The 03:00 UTC job recorded neither a success nor a failure in the last {hours#} hours. Check that a replica held the scheduler role at that time and that the export queue is being worked.'],
  ['ALERT_PAYMENTS_FAILING', 'Payments are not working: the card-form probe is failing'],
  ['ALERT_PAYMENTS_FAILING_DETAIL', 'Customers may be unable to add a card or pay. Failing checks: {problems}. Fix before anything else; payment must always be active.'],
  ['ALERT_FUNCTIONS_FAILING', 'Functions are not working: the canary call is failing'],
  ['ALERT_FUNCTIONS_FAILING_DETAIL', 'The canary function "{name}" of the internal probe project failed {count#} runs in a row: {problem}. Customer function calls are likely failing too. Check fn-router, the sandbox pods and the API gateway.'],

  // PostgreSQL (pg-primary-probe.service.ts, standby-probe.service.ts)
  ['ALERT_NEW_PRIMARY', 'PostgreSQL has a new primary'],
  ['ALERT_NEW_PRIMARY_DETAIL', 'The PostgreSQL timeline moved from {from#} to {to#}: a standby was promoted to primary (failover or switchover). Server address before: {before}; now: {now}. Noticed at {noticedAt}. What to do: check that the standby is back and streaming (pg_standby_unhealthy is raised if it is not), and follow the runbook "the primary changed".'],
  ['ALERT_NEW_PRIMARY_RESTARTED_DETAIL', 'The PostgreSQL timeline moved from {from#} to {to#}: a standby was promoted to primary (failover or switchover). Server address before: {before}; now: {now}. The server start time also changed, from {startedBefore} to {startedAt}. Noticed at {noticedAt}. What to do: check that the standby is back and streaming (pg_standby_unhealthy is raised if it is not), and follow the runbook "the primary changed".'],
  ['ALERT_POSTGRES_RESTARTED', 'PostgreSQL restarted'],
  ['ALERT_POSTGRES_RESTARTED_DETAIL', 'PostgreSQL restarted in place (same primary, timeline {timeline#}): its start time moved from {startedBefore} to {startedAt}. Server address before: {before}; now: {now}. Noticed at {noticedAt}. Every connection was dropped while it was down. If the restart was not planned, find its cause (operator upgrade, a changed setting, a crash) before the next one.'],
  ['ALERT_STANDBY_BEHIND', 'The Postgres standby is not keeping up'],
  ['ALERT_STANDBY_BEHIND_DETAIL', '{problems}. Until it is fixed there is no up-to-date copy to fail over to, and the primary keeps WAL for it (capped by max_slot_wal_keep_size).'],

  // Availability probes and their incidents (platform-prober.service.ts, platform-status.service.ts)
  ['ALERT_COMPONENT_DOWN', '{component@!} is down: the probe has failed for three minutes'],
  ['ALERT_COMPONENT_DOWN_DETAIL', 'Incident {incident} opened automatically. See the Reliability page and {url}.'],
  ['INCIDENT_NOT_RESPONDING', '{component@!} is not responding'],
  ['INCIDENT_OPENED', 'Opened automatically: the probe failed for three consecutive minutes.'],
  ['INCIDENT_RESOLVED', 'Resolved automatically: the probe has passed for five consecutive minutes.'],
  ['COMPONENT_API', 'API'],
  ['COMPONENT_DASHBOARD', 'Dashboard'],
  ['COMPONENT_AUTH', 'Auth'],
  ['COMPONENT_DATABASE', 'Database endpoint'],
  ['COMPONENT_STORAGE', 'Storage'],
  ['COMPONENT_REALTIME', 'Realtime'],
  ['COMPONENT_PROVISIONING', 'Project provisioning'],
  ['COMPONENT_BACKUPS', 'Backups & point-in-time recovery'],
  ['COMPONENT_BILLING', 'Billing & payments'],
  ['COMPONENT_WEBSITE', 'Website & docs'],
  ['COMPONENT_EMAIL', 'E-mail delivery'],
  ['COMPONENT_FUNCTIONS', 'Functions'],

  // Restores, removals, certificates (project-pitr, projects, db-certificates services)
  ['ALERT_RESTORE_REFUSED', 'A point-in-time restore was refused: not enough free disk'],
  ['ALERT_RESTORE_REFUSED_DETAIL', 'A point-in-time restore needs about {neededBytes%} of scratch space and must leave {reserveBytes%} free, but only {availableBytes%} is available on the data volume. The restore was refused before writing anything. The storage autopilot grows the volume when it runs low; check that it has.'],
  ['ALERT_RESTORE_FAILED', 'A point-in-time restore failed'],
  ['ALERT_RESTORE_FAILED_DETAIL', 'Project {project}, job {job}, phase {phase}: {error}'],
  ['ALERT_OFFSITE_FAILED', 'Off-site copy of the backups did not complete'],
  ['ALERT_OFFSITE_FAILED_DETAIL', '{problem@}. The local backups are intact; the copy is tried again every night at 05:00 UTC.'],
  ['ALERT_OFFSITE_FILES', '{failed#} of {total#} backup files could not be copied'],
  ['ALERT_PURGE_FAILING', 'The permanent removal of a project on a reserved compute instance keeps failing'],
  ['ALERT_PURGE_FAILING_DETAIL', "Project {project}: {count#} failed attempts. It stays in the trash (and blocks its team's deletion) until a purge succeeds. Last error: {error}"],
  ['ALERT_TLS_PASS_FAILED', 'Database TLS: the certificate renewal pass failed'],
  ['ALERT_TLS_PASS_FAILED_DETAIL', 'The daily renewal could not run: {error}. Server certificates that end are not replaced.'],
  ['ALERT_TLS_RENEWAL_FAILED', 'Database TLS: server certificate renewal failed for {count#} project(s)'],
  ['ALERT_TLS_RENEWAL_FAILED_DETAIL', 'The daily pass retries. Check the API log for "Database TLS renewal failed" (DB_CRED_ENC_KEY, openssl).'],
  ['ALERT_TLS_EXPIRING', 'Database TLS: {count#} server certificate(s) end within {days#} days'],
  ['ALERT_TLS_EXPIRING_DETAIL', 'Verified database connections to these projects will fail when the certificate ends. Renewal runs daily at 03:20.'],
  ['ALERT_DIRECT_REFUSED', 'Direct database connections are refused by the gate'],
  ['ALERT_DIRECT_REFUSED_DETAIL', 'New direct sessions are refused: {reason}. Pooled connections are unaffected.'],
  ['ALERT_GATE_SILENT_DETAIL', 'The gate has not reported for more than 5 minutes.'],
  ['ALERT_GATE_ALONE_DETAIL', "This pod is not on PostgreSQL's node and knows no gate on that node to pass direct connections to; they are closed. Pooled connections are unaffected."],

  // Realtime from the database log (wal-slot-guard.service.ts)
  ['ALERT_STREAM_DROPPED', 'A database stream slot was dropped'],
  ['ALERT_STREAM_DROPPED_DETAIL', '{slots}. The stream restarts on its own and announces a gap; until then the API path publishes changes.'],
  ['ALERT_STREAM_LAGGING', 'A database stream is falling behind'],
  ['ALERT_STREAM_LAGGING_DETAIL', '{slot}: {heldBytes%} of WAL held'],
  ['ALERT_REALTIME_OFF', 'Realtime from the database log was switched off by the disk guard'],
  ['ALERT_REALTIME_OFF_DETAIL', '{reason@}. Every log slot was dropped so Postgres can recycle WAL; realtime falls back to API writes. A root user reopens it from the console once the cause is fixed.'],
  ['REALTIME_OFF_VOLUME', 'database volume at {percent}% (limit {limit}%)'],
  ['REALTIME_OFF_ARCHIVE', 'WAL archiving failed on two checks in a row'],
  ['REALTIME_OFF_WAL', 'WAL directory holds {usedBytes%} (limit {limitBytes%})'],

  // Backups of the document store (docstore-backup)
  ['ALERT_DOCSTORE_COPY_FAILED', 'Document-store backup off-site copy failed'],
  ['ALERT_DOCSTORE_COPY_FAILED_DETAIL', 'The off-site copy of the document-store backups did not complete: {error}. The local backups are intact; the copy is retried every hour.'],
  ['ALERT_DOCSTORE_UNREADABLE', 'Document-store backups cannot be listed'],
  ['ALERT_DOCSTORE_UNREADABLE_DETAIL', 'The backup bucket {bucket} could not be read: {error}'],
  ['ALERT_DOCSTORE_STALE', 'Document-store backup is stale'],
  ['ALERT_DOCSTORE_STALE_DETAIL', 'The newest complete backup of the document store is {hours#} hours old (limit 36). Check the docstore backup logs and run one from the console.'],
  ['ALERT_DOCSTORE_FAILED', 'Document-store backup failed'],
  ['ALERT_DOCSTORE_FAILED_DETAIL', 'The nightly backup of the MongoDB document store did not complete: {error}. Customer records and vectors are not covered until a run succeeds.'],

  // What people did (audit-policy.ts, audit-log.interceptor.ts)
  ['ALERT_PROJECT_DELETED', 'A project was deleted permanently'],
  ['ALERT_PROJECT_DELETE_REFUSED', 'A permanent project deletion was refused'],
  ['ALERT_PASSWORD_RESET', 'A project database password was reset'],
  ['ALERT_ROLE_DROPPED', 'A project database role was dropped'],
  ['ALERT_ACTION_DETAIL', '{method} {path} by {user} ({role}), status {status}'],

  // Sign-in (turnstile.service.ts)
  ['ALERT_HUMAN_CHECK_SKIPPED', 'Human check is being skipped: Cloudflare Turnstile cannot be reached'],
  ['ALERT_HUMAN_CHECK_SKIPPED_DETAIL', '{count#} {action} requests in the last 10 minutes were let through without Turnstile verification (last error: {reason}). The per-IP rate limit and the sign-in lock still apply.'],

  // Billing (billing.service.ts)
  ['ALERT_RENEWAL_NOT_CHARGED', 'A renewal for team {team} could not be charged'],
  ['ALERT_RENEWAL_NOT_CHARGED_DETAIL', 'The plan stays active and nothing was charged: {error}'],
  ['ALERT_CHARGE_NOT_RECORDED', 'A card charge for team {team} succeeded but was not recorded'],
  ['ALERT_CHARGE_NOT_RECORDED_DETAIL', 'Payment {payment} for ${amount} succeeded; the database write failed: {error}. The next renewal run records it without charging again (Redis marker {marker}).'],
  ['ALERT_INVOICE_PAID_TWICE', 'Invoice {invoice} of team {team} may have been paid twice'],
  ['ALERT_INVOICE_PAID_TWICE_DETAIL', 'The card payment {payment} succeeded after the invoice had been settled by another route. Check it and refund one payment.'],

  // Capacity (capacity-model.ts, capacity-model.service.ts)
  ['ALERT_HEADROOM', 'Capacity headroom is {percent} %: about {projects} more projects fit before {resource@} saturates'],
  ['ALERT_ABOVE_TARGET', '{resource@!} has been above its target for 30 minutes ({percent} % of {ceiling} {unit@})'],
  ['ALERT_REDIS_EVICTING', 'Redis evicted {count#} keys in the last 5 minutes: the cache is at its memory limit'],
  ['CAPACITY_BOTTLENECK', "{resource@!} gives out first: {used} of {ceiling} {unit@} used ({percent} %), room for about {projects} more projects at today's awake share."],
  ['CAPACITY_ALL_AWAKE', "If every project woke at once, {resource@!} would be over its target: capacity falls to {max} projects. Idle deactivation is what keeps today's {projects} affordable; keep the sweep on and PgBouncer min_pool_size at 0."],
  ['CAPACITY_ABOVE_TARGET', '{resource@!} is above its target now ({percent} % of {ceiling} {unit@}).'],
  ['CAPACITY_PLACEHOLDERS', 'Half or more of the ceilings are placeholders: run the sampler for a day and a benchmark before planning from these numbers.'],
  ['CAPACITY_FINE', 'Every resource is under its target with room to grow; revisit after the next benchmark.'],
  ['RESOURCE_PG_CONNECTIONS', 'Postgres connections'],
  ['RESOURCE_PG_CONNECTIONS', 'pg_connections'],
  ['RESOURCE_POOLER_CLIENTS', 'Pooler client connections'],
  ['RESOURCE_POOLER_CLIENTS', 'pgbouncer_clients'],
  ['RESOURCE_HOST_CPU', 'Host CPU'],
  ['RESOURCE_HOST_CPU', 'host_cpu'],
  ['RESOURCE_HOST_MEMORY', 'Host memory'],
  ['RESOURCE_HOST_MEMORY', 'host_memory'],
  ['RESOURCE_DISK', 'Disk'],
  ['RESOURCE_DISK', 'disk'],
  ['RESOURCE_REDIS_MEMORY', 'Redis memory'],
  ['RESOURCE_REDIS_MEMORY', 'redis_memory'],
  ['RESOURCE_API_THROUGHPUT', 'API throughput'],
  ['RESOURCE_API_THROUGHPUT', 'api_rps'],
  ['UNIT_CONNECTIONS', 'connections'],
  ['UNIT_CORES', 'cores'],

  // What fills the disk (disk-usage.service.ts)
  ['DISK_DATA', 'Data volume'],
  ['DISK_DATA_NOTE', 'Docker data root: databases, file storage, images and logs'],
  ['DISK_SYSTEM', 'System disk'],
  ['DISK_SYSTEM_NOTE', 'Operating system, swap and working files'],
  ['DISK_SYSTEM_UNMEASURED', 'Not measured: mount a host directory at {path} (read-only) to enable it'],
  ['DISK_BUCKETS_UNMEASURED', 'Bucket inventory not measured yet'],
  ['DISK_BUCKETS_HINT', '{count#} bucket · {content@!}'],
  ['DISK_BUCKETS_HINT', '{count#} buckets · {content@!}'],
  ['DISK_PROJECT_DATABASES', 'Project databases'],
  ['DISK_PROJECT_DATABASES_HINT', 'Active and deactivated projects, pg_database_size'],
  ['DISK_LEFTOVER_DATABASES', 'Leftover project databases'],
  ['DISK_LEFTOVER_DATABASES_HINT', 'Databases of deleted projects, or kb_ databases no project owns, still on disk'],
  ['DISK_PLATFORM_DATABASES', 'Platform databases'],
  ['DISK_PLATFORM_DATABASES_HINT', 'Control plane and auth'],
  ['DISK_PROJECT_FILES', 'Project files'],
  ['DISK_PROJECT_FILES_HINT', 'buckets of active and deactivated projects'],
  ['DISK_BACKUPS', 'Backups'],
  ['DISK_BACKUPS_HINT', 'point-in-time recovery bases and WAL, nightly auto-backups'],
  ['DISK_STALE_FILES', 'Files of deleted projects'],
  ['DISK_STALE_FILES_HINT', 'left behind by deleted projects (deactivated projects count as live)'],
  ['DISK_PLATFORM_FILES', 'Platform files'],
  ['DISK_PLATFORM_FILES_HINT', 'feedback attachments, exports, imports, marketing'],
  ['DISK_ORPHAN_FILES', 'Buckets with no owning project'],
  ['DISK_ORPHAN_FILES_HINT', 'mostly legacy kb- names from before the rename'],
  ['DISK_WAL_ARCHIVE', 'WAL archive spool'],
  ['DISK_WAL_ARCHIVE_HINT', 'Finished WAL segments waiting to be shipped for point-in-time recovery'],
  ['DISK_RESTORE_SCRATCH', 'Recovery scratch'],
  ['DISK_RESTORE_SCRATCH_HINT', 'Base backups unpacked for a running or finished point-in-time restore'],
  ['DISK_IMAGES', 'Docker images'],
  ['DISK_IMAGES_HINT', 'Unique image layers; the guard prunes unused ones'],
  ['DISK_BUILD_CACHE', 'Build cache'],
  ['DISK_BUILD_CACHE_HINT', 'Reproducible; pruned by the guard'],
  ['DISK_CONTAINERS', 'Container layers'],
  ['DISK_CONTAINERS_HINT', 'Writable layers of running containers'],
];

/**
 * Why a step of a marketing campaign failed, as the campaign keeps it: the message of the exception that ended it.
 * Same codes as those exceptions (modules/marketing-agency), so the texts are in the dashboard's serverErrors.json.
 */
export const CAMPAIGN_ERRORS: readonly (readonly [code: string, text: string])[] = [
  ['COPYWRITING_NOT_CONFIGURED', 'Copywriting is unavailable: set ANTHROPIC_API_KEY to enable it.'],
  ['COPYWRITING_DECLINED', 'Claude declined to write this campaign ({category}). Rewrite the brief and try again.'],
  ['COPYWRITING_UNREADABLE', 'Claude returned copy that could not be read.'],
  ['VOICEOVER_NOT_CONFIGURED', 'Voiceover is unavailable: set ELEVENLABS_API_KEY to enable it.'],
  ['VOICEOVER_VOICE_REQUIRED', 'No voice selected. Pick a voice, or set ELEVENLABS_VOICE_ID as the default.'],
  ['VOICEOVER_REFUSED', 'ElevenLabs rejected the voiceover ({status}). {reason}'],
  ['RENDERING_NOT_CONFIGURED', 'Rendering is unavailable: set FAL_KEY to enable image and video generation.'],
  ['RENDERING_TIMED_OUT', 'fal.ai did not finish rendering with {model} within 10 minutes.'],
  ['RENDERING_UNREACHABLE', 'fal.ai could not be reached: {reason}'],
  ['RENDERING_REFUSED', 'fal.ai rejected the render ({status}). {reason}'],
  ['RENDERING_EMPTY', 'fal.ai returned no asset for {model}.'],
  ['PUBBLER_NO_REFERENCE', 'Pubbler accepted the media but returned no reference.'],
  ['PUBBLER_NOT_CONFIGURED', 'Publishing is unavailable: set PUBBLER_API_URL and PUBBLER_API_KEY to enable it.'],
  ['PUBBLER_UNREACHABLE', 'Pubbler could not be reached: {reason}'],
  ['PUBBLER_REFUSED', 'Pubbler rejected the request ({status}). {reason}'],
  ['PUBBLER_UNREADABLE', 'Pubbler returned a response that could not be read.'],
];

const consoleTextCode = textCodeIn(CONSOLE_TEXTS);
// Lines of one page each: the alerts for ROOT, the signals about Functions, the probes and so on.
const rootAlertText = textCodeIn(ROOT_ALERT_TEXTS);
/** The title or message of a ROOT alert. What a restore check said is quoted in it and has a code of its own. */
export function rootAlertCode(text: unknown): TextCode | null {
  const code = rootAlertText(text);
  const quoted = code?.params?.result ? 'result' : code?.params?.reason ? 'reason' : null;
  if (!code || !quoted) return code;
  const said = String(code.params![quoted]);
  const inner = quoted === 'result' ? restoreCheckCode(said) : textCode(said);
  return inner ? { ...code, nested: { ...code.nested, [quoted]: inner } } : code;
}
export const functionSignalCode = textCodeIn(FUNCTION_SIGNAL_TEXTS);
export const probeDetailCode = textCodeIn(PROBE_TEXTS);
const insightCode = textCodeIn(INSIGHT_TEXTS);
export const quickbooksErrorCode = textCodeIn(QUICKBOOKS_TEXTS);
const campaignErrorCode = textCodeIn(CAMPAIGN_ERRORS);

type Failing = { error?: string | null };

/** A campaign as the API answers it: `errorCode` beside the stored `error` of the campaign and of each asset. */
export function withCampaignErrorCodes<A extends Failing, C extends Failing & { assets?: A[] }>(campaign: C): C & { errorCode?: TextCode } {
  const own = <T extends Failing>(row: T): T => {
    const errorCode = campaignErrorCode(row.error);
    return errorCode ? { ...row, errorCode } : row;
  };
  return { ...own(campaign), ...(campaign.assets ? { assets: campaign.assets.map(own) } : {}) };
}

/**
 * `textCodes` for an answer of the console: a code for every line of these texts that has one, by the English line.
 * A text of several lines (the advice in a capacity alert) is looked up line by line. Spread into the answer.
 */
export function consoleTextCodes(texts: Iterable<unknown>): { textCodes?: TextCodes } {
  const textCodes: TextCodes = {};
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const line of text.split('\n')) {
      const code = consoleTextCode(line);
      if (code) textCodes[line] = code;
    }
  }
  return Object.keys(textCodes).length ? { textCodes } : {};
}

/** An answer of the traffic or billing tab: `textCodes` for what it says about a source that did not answer. */
export function withInsightCodes<A extends object>(answer: A): A & { textCodes?: TextCodes } {
  const { message, error, note, github } = answer as Record<string, unknown>;
  const hint = (github as { clonesHint?: unknown } | null | undefined)?.clonesHint;
  const textCodes: TextCodes = {};
  for (const line of [message, error, note, hint]) {
    const code = insightCode(line);
    if (code) textCodes[line as string] = code;
  }
  return Object.keys(textCodes).length ? { ...answer, textCodes } : answer;
}
