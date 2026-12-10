import { hostname } from 'os';

/**
 * One audit record as it leaves the platform.
 *
 * It carries exactly what the `audit_logs` row carries — actor, action,
 * resource, outcome, timing — and nothing the row does not: no request body,
 * no headers, no token. A recognised domain action may add `changes`, the
 * redacted difference the row also keeps. The DB row stays the durable record; this is the copy
 * that goes to the operator's log pipeline.
 */
export interface AuditEvent {
  /** `audit_logs.id` when the row was written; absent when the write failed. */
  id?: string;
  /** ISO 8601. */
  time: string;
  source: 'http' | 'root_action' | 'test';
  traceId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  severity: string;
  success: boolean;
  latencyMs?: number;
  method?: string;
  path?: string;
  statusCode?: number | null;
  /** What a recognised domain action changed (#188): `{ field: { from, to } }`, credentials redacted. */
  changes?: Record<string, { from: unknown; to: unknown }>;
  /** The entity `changes` describes (e.g. `project`, `api_token`). */
  entity?: string;
  /** Container hostname — tells replicas apart. */
  host: string;
  env: string;
  product: 'basefyio';
}

export interface AuditEventInput {
  id?: string;
  createdAt?: Date | string;
  source: AuditEvent['source'];
  traceId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  severity: string;
  success: boolean;
  latencyMs?: number;
  method?: string;
  path?: string;
  statusCode?: number | null;
  changes?: Record<string, { from: unknown; to: unknown }> | null;
  entity?: string | null;
}

const HOST = hostname();

export function toAuditEvent(input: AuditEventInput): AuditEvent {
  const time =
    input.createdAt instanceof Date
      ? input.createdAt.toISOString()
      : typeof input.createdAt === 'string'
        ? input.createdAt
        : new Date().toISOString();
  const event: AuditEvent = {
    time,
    source: input.source,
    traceId: input.traceId,
    actorUserId: input.actorUserId,
    actorRole: input.actorRole,
    action: input.action,
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    severity: input.severity,
    success: input.success,
    host: HOST,
    env: process.env.NODE_ENV || 'development',
    product: 'basefyio',
  };
  if (input.id) event.id = input.id;
  if (typeof input.latencyMs === 'number') event.latencyMs = input.latencyMs;
  if (input.method) event.method = input.method;
  if (input.path) event.path = input.path;
  if (input.statusCode !== undefined) event.statusCode = input.statusCode;
  if (input.changes) event.changes = input.changes;
  if (input.entity) event.entity = input.entity;
  return event;
}
