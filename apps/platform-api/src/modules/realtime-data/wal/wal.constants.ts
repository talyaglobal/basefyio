/**
 * Realtime from the database log (plan `.claude/notes/wal-realtime-plan.md`): shared names and limits.
 *
 * Nothing here opens a connection. With REALTIME_WAL_MODE=off (the default) no code path that reads
 * the log is reachable; see wal-gates.service.ts for the four gates.
 */

export type RealtimeWalMode = 'off' | 'inline' | 'worker';

export function parseWalMode(raw: unknown): RealtimeWalMode {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'inline' || v === 'worker' ? v : 'off';
}

/** Every slot this feature owns starts with this prefix; it is the registry (plan 2.2). */
export const WAL_SLOT_PREFIX = 'bf_rt_';

/** Slot name for a project: prefix + project id without dashes (lowercase, at most 63 bytes). */
export function walSlotName(projectId: string): string {
  return `${WAL_SLOT_PREFIX}${projectId.replace(/-/g, '').toLowerCase().replace(/[^a-z0-9_]/g, '')}`.slice(0, 63);
}

/** Publications created in each switched-on project database (plan 2.3). */
export const WAL_PUBLICATION = 'bf_realtime';
export const WAL_PUBLICATION_INSERT_ONLY = 'bf_realtime_ins';

/** Schemas whose tables may be published, and the event kind each one maps to. */
export const WAL_SCHEMA_KIND: Readonly<Record<string, 'table' | 'collection'>> = { public: 'table', nosql: 'collection' };

/** Redis key that says a live log stream publishes this project's changes (TTL 15 s, renewed every 5 s). */
export const walLiveKey = (projectId: string) => `rt:wal:live:${projectId}`;
export const WAL_LIVE_TTL_SEC = 15;
export const WAL_LIVE_RENEW_MS = 5_000;

/** Redis key that keeps a project's stream closed while its database is renamed, dropped or restored. */
export const walHoldKey = (projectId: string) => `rt:wal:hold:${projectId}`;
export const WAL_HOLD_TTL_SEC = 600;

/** Lease held by the one process that runs every stream (plan 2.4). Correctness does not rest on it. */
export const WAL_DECODER_LEASE_KEY = 'basefyio:wal-decoder';

/** Global breaker key: set by the slot guard; while present every gate reads as closed (plan 2.6 layer 3). */
export const WAL_BREAKER_KEY = 'rt:wal:breaker';

/** Caps (plan 2.4) [est]; replaced by Stage 0/5 measurements. */
export const WAL_LIMITS = {
  /** Events per second per project, sustained, and the burst on top. */
  eventsPerSecond: 200,
  burst: 1_000,
  /** Changes of one entity in one transaction that become events; the rest are announced as skipped. */
  changesPerTxPerEntity: 2_000,
  /** Largest event; a bigger row is sent as its key only, marked `truncated`. */
  maxEventBytes: 1024 * 1024,
  /** Decoded changes held in memory before the socket is paused. */
  maxQueuedChanges: 20_000,
  /** How long slot creation may wait for older transactions (plan R7). */
  slotCreateTimeoutMs: 5 * 60_000,
  /** Standby status update interval. */
  statusIntervalMs: 1_000,
} as const;
