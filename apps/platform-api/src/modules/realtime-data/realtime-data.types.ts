/**
 * Types shared by the realtime-data services. They live apart from the
 * service so the fan-out, policy and presence services can import them
 * without importing each other.
 */

export type DataChangeType = 'INSERT' | 'UPDATE' | 'DELETE';
export type RealtimeKind = 'table' | 'collection';

export interface DataChangeEvent {
  eventId: string;
  type: DataChangeType;
  kind: RealtimeKind;
  entity: string;
  new: Record<string, unknown> | null;
  old: Record<string, unknown> | null;
  commitTimestamp: string;
  /**
   * Set on an INSERT written as an upsert (`ON CONFLICT … DO UPDATE`): the row
   * may already have existed, so a client should replace by primary key rather
   * than append (#434). Absent on a plain insert.
   */
  upsert?: true;
  /**
   * `partial` names the table's columns the row (`new`, or `old` on a DELETE) does not carry: a
   * write that returned some columns only (SQL `RETURNING id`), or, from the database log, large
   * unchanged values. A DELETE marked so is not delivered to policy-checked subscribers of a
   * row-level-security table (#429).
   * Events read from the database log only (all optional, so older consumers are unaffected):
   * `truncated` marks a row larger than the event limit, sent as its key only;
   * `oldKeyOnly` marks a DELETE whose `old` holds only the key (the table keeps no previous values),
   * which policy-checked subscribers of a row-level-security table do not receive.
   */
  partial?: string[];
  truncated?: true;
  oldKeyOnly?: true;
}

/** Postgres role a subscriber is evaluated as. Mirrors ApiKeyPayload.dbRole. */
export type SubscriberRole = 'anon' | 'authenticated' | 'service_role';

/** What the policy filter needs to know about a subscriber. */
export interface PolicySubscriber {
  id: string;
  role: SubscriberRole;
  jwtClaims?: Record<string, unknown>;
  /** Hash of (role, stable claims) — subscribers in one group share a policy verdict. */
  policyGroup: string;
  /** Server-side row filters; the columns they name must be readable by the role. */
  filters?: ReadonlyArray<{ column: string }>;
}

/** Events a subscriber can receive besides the SSE `ready` and `ping` frames. */
export type FanoutKind = 'data_change' | 'broadcast' | 'presence' | 'system';

/**
 * A `system` fan-out message: a frame for every subscriber of the project (or of one channel), such as
 * the `warning` frames `stream_gap` and `changes_skipped` of Realtime from the database log. Not replayed.
 */
export interface SystemFrame {
  frame: 'warning';
  data: { code: string; message: string; [k: string]: unknown };
}

/** One message on its way to subscribers, locally or through Redis. */
export interface FanoutMessage {
  v: 1;
  /** instanceId of the API process that published it. */
  origin: string;
  kind: FanoutKind;
  projectId: string;
  /** 'table:orders' | 'collection:posts' | 'broadcast:room-1' */
  channel: string;
  event: unknown;
  /** Subscription id that must not receive this message (a sender's own broadcast). */
  exclude?: string;
  /** Deliver to this subscription id only (a presence sync for the joiner). */
  only?: string;
}

export interface BroadcastEvent {
  eventId: string;
  channel: string;
  event: string;
  payload: unknown;
  sender: { role: SubscriberRole; sub?: string };
  sentAt: string;
}

export interface PresenceMember {
  key: string;
  meta?: Record<string, unknown>;
  lastSeen: number;
}

export interface PresenceEvent {
  type: 'join' | 'leave' | 'sync';
  channel: string;
  key?: string;
  meta?: Record<string, unknown>;
  members?: PresenceMember[];
  truncated?: boolean;
  at: string;
}
