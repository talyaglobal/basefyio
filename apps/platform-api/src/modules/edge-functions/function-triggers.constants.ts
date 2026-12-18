/**
 * Functions event triggers (Stage 16): sources, event names, caps and delivery timing.
 * Plan: .claude/notes/functions-parity-roadmap.md (Stage 16) and the outbox design of the 2026-11-20 note (5.5).
 */

export const TRIGGER_SOURCES = ['database', 'storage', 'auth'] as const;
export type TriggerSource = (typeof TRIGGER_SOURCES)[number];

export const SOURCE_EVENTS: Record<TriggerSource, readonly string[]> = {
  database: ['insert', 'update', 'delete'],
  storage: ['object.created', 'object.deleted'],
  auth: ['user.created', 'user.signed_in', 'user.deleted'],
};

/** The event type a function sees (`type` in the body, `x-bf-event-type`). */
export function eventTypeOf(source: TriggerSource, event: string): string {
  return source === 'database' ? `db.${event}` : `${source}.${event}`;
}
export const ASYNC_EVENT_TYPE = 'invoke.async';

export const EVENT_STATUS = { PENDING: 'pending', RUNNING: 'running', DELIVERED: 'delivered', DEAD: 'dead' } as const;
export type EventStatus = (typeof EVENT_STATUS)[keyof typeof EVENT_STATUS];

export const TRIGGER_STATE = { PENDING: 'pending', ACTIVE: 'active', PAUSED: 'paused', ERROR: 'error' } as const;

/** Triggers one function may have. */
export const MAX_TRIGGERS_PER_FUNCTION = 10;

/**
 * Per-plan caps (Free-tier projects as defined by function-limits.ts `isFreeTier`, everyone else "paid"):
 * triggers per project, events accepted per project per minute, events waiting for delivery per project.
 */
export interface TriggerCaps {
  triggersPerProject: number;
  eventsPerMinute: number;
  pendingEvents: number;
}
export const TRIGGER_CAPS: { free: TriggerCaps; paid: TriggerCaps } = {
  free: { triggersPerProject: 5, eventsPerMinute: 300, pendingEvents: 10_000 },
  paid: { triggersPerProject: 50, eventsPerMinute: 3_000, pendingEvents: 100_000 },
};

/** Delivery attempts per event: default and the range a trigger may choose. */
export const DEFAULT_MAX_ATTEMPTS = 5;
export const MIN_MAX_ATTEMPTS = 1;
export const MAX_MAX_ATTEMPTS = 10;

/** Exponential backoff: 10 s, 20 s, 40 s ... at most 1 h, with +-20% jitter. */
export const BACKOFF_BASE_MS = 10_000;
export const BACKOFF_MAX_MS = 3_600_000;

/** A claimed event is invisible to other claims this long (the longest wall clock, 150 s, plus slack). */
export const LEASE_MS = 180_000;

/** Deliveries one API process runs at once, and per project (fairness: one project cannot take every slot). */
export const DELIVERY_MAX_INFLIGHT = 16;
export const DELIVERY_PER_PROJECT_INFLIGHT = 2;

/** Circuit breaker per function: this many failures in a row open it, first for 60 s, doubling up to 30 min. */
export const BREAKER_FAILURES = 10;
export const BREAKER_BASE_MS = 60_000;
export const BREAKER_MAX_MS = 30 * 60_000;

/** Outbox in the project database: rows moved per poll, projects polled per second, idle poll interval. */
export const PUMP_BATCH = 200;
export const PUMP_PROJECTS_PER_TICK = 25;
export const PUMP_IDLE_MS = 1_000;
/** How long the pump keeps the list of active database triggers. A trigger created through the other API replica is seen after at most this long. */
export const TRIGGER_CACHE_MS = 2_000;
/** Rows waiting in one project's outbox before its database triggers pause (the customer's disk is protected). */
export const OUTBOX_MAX_ROWS = 100_000;

/** Asynchronous calls: request body cap (stored until delivered) and header bytes kept. */
export const ASYNC_MAX_BODY_BYTES = 256 * 1024;
export const ASYNC_MAX_HEADER_BYTES = 16 * 1024;

/** Retention: delivered events 3 days, dead ones 14 days. */
export const DELIVERED_RETENTION_MS = 3 * 86_400_000;
export const DEAD_RETENTION_MS = 14 * 86_400_000;

/** Events "run again" takes in one request. */
export const MAX_RETRY_BATCH = 500;

/** Schemas a database trigger may never attach to (platform-managed or system). */
export const RESERVED_SCHEMAS = new Set([
  'bf_hooks',
  'information_schema',
  'auth',
  'storage',
  'realtime',
  '_realtime',
  'extensions',
  'graphql',
  'graphql_public',
  'vault',
  'net',
  'cron',
  'pgbouncer',
  'supabase_functions',
  'supabase_migrations',
]);

/** Name of the database trigger the platform attaches for one trigger row. */
export function dbTriggerName(triggerId: string): string {
  return `bf_hook_${triggerId.replace(/-/g, '').toLowerCase()}`;
}
