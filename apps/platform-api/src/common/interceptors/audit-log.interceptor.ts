import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
  Optional,
  HttpException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaClient } from '@prisma/client';
import { Observable, tap, catchError, throwError, from, switchMap } from 'rxjs';
import { AuditSinkService } from '../audit/audit-sink.service';
import { toAuditEvent } from '../audit/audit-event';
import { classifyHttpAudit } from './http-audit-class';
import { auditAlertEventId, auditAlertFor, isPlainRead, isSkippedPollingRead, PlainReadLimiter, plainReadLimitFromEnv } from '../audit/audit-policy';
import { PlatformAlertsService } from '../../modules/platform-alerts/platform-alerts.service';
import { AuditLogWriterService } from '../db/audit-log-writer.service';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { diffForAudit, redactForAudit, AuditChanges } from '../audit/audit-redact';
import { loadSnapshot, matchSnapshotRule, MatchedSnapshot, SnapshotDb, SnapshotState } from '../audit/audit-snapshots';

/** AUDIT_CHANGES=off stops loading entity states for the `changes` field (#188). Read per call. */
function auditChangesEnabled(): boolean {
  return (process.env.AUDIT_CHANGES ?? 'on').toLowerCase() !== 'off';
}

/** What a recognised domain action changed, as the interceptor hands it to `persistAudit`. */
interface DomainChange {
  entity: string;
  before: SnapshotState | undefined;
  after: SnapshotState | undefined;
  changes: AuditChanges | null;
}

/** Query parameters that carry credentials; never stored in the audit log (#15). */
const SECRET_QUERY_PARAMS = new Set(['access_token', 'token', 'apikey', 'api_key', 'refresh_token', 'id_token', 'ticket']);

/**
 * The query string of `url` with credential parameters replaced by
 * `[redacted]`, or undefined when there is none. Other parameters stay as they
 * were, so audit classification (e.g. `purge=true`) still sees them.
 */
export function redactedQuery(url: string): string | undefined {
  const at = (url || '').indexOf('?');
  if (at < 0) return undefined;
  const raw = url.slice(at + 1);
  if (!raw) return raw;
  return raw
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {
        // keep the raw key
      }
      return SECRET_QUERY_PARAMS.has(key.toLowerCase()) ? `${rawKey}=[redacted]` : pair;
    })
    .join('&');
}

/**
 * A handler of a request without a signed-in user sets this on the request once it knows whose request it was (the
 * last step of a mobile sign-in). The body of such a request is not recorded: it can carry a one-time secret.
 */
export interface AuditAs {
  actorUserId: string;
  /** What the request made or changed, when the address does not name it. */
  resourceId?: string;
}

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger('AuditLog');
  /**
   * The direct-insert path's own client (AUDIT_LOG_BATCH=off), created on first
   * use: with batching on it is never built, so it opens no second pool.
   */
  private static prisma: PrismaClient | null = null;
  private static client(): PrismaClient {
    if (!AuditLogInterceptor.prisma) AuditLogInterceptor.prisma = new PrismaClient();
    return AuditLogInterceptor.prisma;
  }

  /**
   * The forwarder is optional so the interceptor still constructs on its own
   * (tests, and the integration spec that overrides it). With no forwarder
   * configured, `enqueue` is a no-op.
   */
  constructor(
    @Optional() private readonly auditSink?: AuditSinkService,
    @Optional() private readonly alerts?: PlatformAlertsService,
    @Optional() private readonly writer?: AuditLogWriterService,
    @Optional() private readonly prismaService?: PrismaService,
  ) {}

  /** Where entity states are read from; none in unit tests that pass no client. */
  private snapshotDb(): SnapshotDb | null {
    return (this.prismaService as unknown as SnapshotDb | undefined) ?? null;
  }

  /** Successful plain GETs are kept at a bounded rate per actor (AUDIT_GET_LOG_PER_MINUTE, default 60; 0 = no limit). */
  private readonly readLimiter = new PlainReadLimiter(plainReadLimitFromEnv());

  private getActorRole(user: any): string {
    const roles = Array.isArray(user?.roles) ? user.roles : [];
    if (roles.includes('ROOT')) return 'ROOT';
    if (roles.includes('ADMIN')) return 'ADMIN';
    if (roles.includes('USER')) return 'USER';
    return 'UNKNOWN';
  }

  /**
   * Who made this request, for requests that carry an API key instead of a
   * dashboard session.
   *
   * These were not recorded at all: the audit log kept only requests with a
   * JWT user, so everything the SDK and every key-authed caller did was
   * invisible — including, before the keys were bound to their project, a key
   * reaching another tenant. An attack over the public key left no trace.
   *
   * There is no platform user behind a key, so the project stands in as the
   * actor and the role says which key was used and whether an end user had
   * signed in behind it.
   */
  private resolveApiKeyActor(
    request: any,
  ): { actorUserId: string; actorRole: string; projectId: string } | null {
    const key = request?.apiKeyPayload;
    if (!key?.projectId) return null;

    const sub =
      key.jwtClaims && typeof key.jwtClaims.sub === 'string' ? key.jwtClaims.sub : undefined;
    const role =
      key.role === 'service'
        ? 'SERVICE_KEY'
        : key.dbRole === 'authenticated'
          ? 'ANON_KEY_USER'
          : 'ANON_KEY';

    return {
      actorUserId: sub ? `project:${key.projectId}/user:${sub}` : `project:${key.projectId}`,
      actorRole: role,
      projectId: key.projectId,
    };
  }

  private normalizeResourceType(url: string): string {
    const clean = (url || '').split('?')[0];
    const parts = clean.split('/').filter(Boolean);
    if (parts.length === 0) return 'system';
    if (parts[0] === 'api' && parts[1]) return parts[1];
    return parts[0];
  }

  private async persistAudit(input: {
    traceId: string;
    actorUserId: string;
    actorRole: string;
    action: string;
    resourceType: string;
    success: boolean;
    latencyMs: number;
    metadataJson?: Record<string, unknown>;
    /** Instead of the id in the address. */
    resourceId?: string;
    /** Redacted request body; kept only for recognised domain actions. */
    requestBody?: unknown;
    domain?: DomainChange | null;
  }) {
    const path = (input.metadataJson?.url as string | undefined) || '';
    const method = (input.metadataJson?.method as string | undefined) || '';
    const statusCode = input.metadataJson?.statusCode as number | undefined;
    const ipAddress = (input.metadataJson?.ipAddress as string | undefined) ?? null;
    const userAgent = (input.metadataJson?.userAgent as string | undefined) ?? null;
    const query = input.metadataJson?.query as string | undefined;
    // Allow-listed console polling reads are not recorded when they succeed (see SKIPPED_POLLING_READS).
    if (isSkippedPollingRead(method, path, input.success)) return;
    const classified = classifyHttpAudit({ method, path, query, success: input.success, statusCode });
    if (input.resourceId) classified.resourceId = input.resourceId;

    if (isPlainRead(method, input.success, classified) && !this.readLimiter.allow(input.actorUserId)) return;

    const rule = auditAlertFor(classified.event);
    if (rule && this.alerts) {
      void this.alerts.raise({
        kind: rule.kind,
        severity: rule.severity,
        title: rule.title,
        detail: `${method} ${path} by ${input.actorUserId} (${input.actorRole}), status ${statusCode ?? 'n/a'}`,
        metadata: { event: classified.event, resourceType: classified.resourceType, resourceId: classified.resourceId, actorUserId: input.actorUserId, ipAddress },
        // One alert per kind and resource per hour (a retry loop stays one alert), but a
        // different resource, e.g. a second project deleted by another customer, is never absorbed.
        eventId: auditAlertEventId(rule.kind, classified.resourceId ?? input.actorUserId),
      });
    }

    const domain = input.success ? (input.domain ?? null) : null;
    // The body is kept only where it says what a recognised action set, never for plain
    // access (SQL text, row data and uploads stay out of the audit log).
    const requestBody = (domain || classified.event) && input.requestBody != null ? input.requestBody : undefined;

    const beforeSnapshot: Prisma.InputJsonValue = domain
      ? {
          audit: 'basefyio.http',
          snapshot: 'before',
          action: input.action,
          resourceType: classified.resourceType,
          entity: domain.entity,
          state: (domain.before === undefined ? 'unavailable' : redactForAudit(domain.before)) as Prisma.InputJsonValue,
        }
      : {
          audit: 'basefyio.http',
          snapshot: 'before',
          note: 'HTTP access audit: no domain entity diff; request context is recorded in After.',
          action: input.action,
          resourceType: classified.resourceType,
        };

    const afterSnapshot: Prisma.InputJsonValue = {
      audit: 'basefyio.http',
      snapshot: 'after',
      method,
      path,
      statusCode: statusCode ?? null,
      latencyMs: input.latencyMs,
      success: input.success,
      event: classified.event,
      ipAddress,
      userAgent,
      ...(domain
        ? {
            entity: domain.entity,
            state: (domain.after === undefined ? 'unavailable' : redactForAudit(domain.after)) as Prisma.InputJsonValue,
            changes: (domain.changes ?? null) as Prisma.InputJsonValue,
          }
        : {}),
      ...(requestBody !== undefined ? { requestBody: requestBody as Prisma.InputJsonValue } : {}),
    };

    const data = {
      traceId: input.traceId,
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: input.action,
      resourceType: classified.resourceType,
      resourceId: classified.resourceId,
      severity: classified.severity,
      success: input.success,
      beforeJson: beforeSnapshot,
      afterJson: afterSnapshot,
      metadataJson: {
        latencyMs: input.latencyMs,
        method: input.metadataJson?.method,
        url: input.metadataJson?.url,
        statusCode: input.metadataJson?.statusCode,
        event: classified.event,
        ipAddress,
        userAgent,
        ...(domain?.changes ? { entity: domain.entity, changes: domain.changes } : {}),
      } as Prisma.InputJsonValue,
    };

    let row: { id: string; createdAt: Date } | null = null;
    if (this.writer?.enabled) {
      // Batched (AUDIT_LOG_BATCH, default on): the id and time the column
      // defaults would have set are set here, so the stored row is the same and
      // the forwarded copy can still name it.
      row = { id: randomUUID(), createdAt: new Date() };
      this.writer.add({ ...data, ...row });
    } else {
      try {
        row = await AuditLogInterceptor.client().auditLog.create({ data });
      } catch (err: any) {
        this.logger.warn(`Failed to persist audit log: ${err?.message || err}`);
      }
    }

    // Forwarded whether or not the row was written: when the database is the
    // thing that failed, the external copy is the only record left.
    try {
      this.auditSink?.enqueue(
        toAuditEvent({
          id: row?.id,
          createdAt: row?.createdAt,
          source: 'http',
          traceId: input.traceId,
          actorUserId: input.actorUserId,
          actorRole: input.actorRole,
          action: input.action,
          resourceType: classified.resourceType,
          resourceId: classified.resourceId,
          severity: classified.severity,
          success: input.success,
          latencyMs: input.latencyMs,
          method,
          path,
          statusCode: statusCode ?? null,
          changes: domain?.changes ?? null,
          entity: domain?.changes ? domain.entity : null,
        }),
      );
    } catch (err: any) {
      this.logger.warn(`Failed to forward audit event: ${err?.message || err}`);
    }
  }

  /**
   * The status a failed request will be answered with. By the time `catchError`
   * runs, the exception filter has not written the response yet, so
   * `response.statusCode` still holds the default (200, or 201 for a POST):
   * reading it recorded every failure as a success code. The error carries the
   * real one.
   */
  private failureStatus(err: unknown): number {
    if (err instanceof HttpException) return err.getStatus();
    const carried = (err as { status?: unknown; statusCode?: unknown } | null) ?? {};
    const code = typeof carried.status === 'number' ? carried.status : carried.statusCode;
    return typeof code === 'number' && code >= 400 && code < 600 ? code : 500;
  }

  /**
   * Stdout line for a successful request. Authenticated requests are already
   * persisted by `persistAudit`, so by default only slow ones are logged (one
   * warn line). `AUDIT_LOG_STDOUT=all` adds a line per request. The query string
   * is never printed. Env is read per call so tests can change it.
   */
  private logRequest(method: string, url: string, actorUserId: string | undefined, duration: number) {
    const path = String(url ?? '').split('?')[0];
    const who = actorUserId ?? 'anonymous';
    const slowRaw = Number(process.env.AUDIT_LOG_SLOW_MS);
    const slowMs =
      process.env.AUDIT_LOG_SLOW_MS && Number.isFinite(slowRaw) && slowRaw >= 0 ? slowRaw : 1000;
    if (duration >= slowMs) {
      this.logger.warn(`slow request: ${method} ${path} — user=${who} — ${duration}ms`);
    } else if (process.env.AUDIT_LOG_STDOUT === 'all') {
      this.logger.log(`${method} ${path} — user=${who} — ${duration}ms`);
    }
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();
    const { method, url, user } = request;
    const keyActor = this.resolveApiKeyActor(request);
    const actorUserId = user?.sub ?? keyActor?.actorUserId;
    const shouldAudit = method !== 'OPTIONS' && !!actorUserId;
    const traceId = request?.traceId || 'unknown';
    const actorRole = user?.sub ? this.getActorRole(user) : (keyActor?.actorRole ?? 'UNKNOWN');
    const resourceType = this.normalizeResourceType(url);
    const action = `${method} ${url.split('?')[0]}`;
    const now = Date.now();

    // #188: for a few domain actions, the entity's state before and after, and the
    // request body, redacted at once (the handler may mutate the body object).
    const isWrite = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
    const db = shouldAudit && isWrite && auditChangesEnabled() ? this.snapshotDb() : null;
    const matched: MatchedSnapshot | null = db ? matchSnapshotRule(method, url) : null;
    let requestBody: unknown;
    if (shouldAudit && isWrite) {
      try {
        requestBody = redactForAudit(request?.body);
      } catch {
        requestBody = undefined;
      }
    }
    let before: SnapshotState | undefined;

    const auditNamed = (success: boolean, statusCode: number | undefined, latencyMs: number) => {
      const named = request.auditAs as AuditAs | undefined;
      if (shouldAudit || !named) return;
      void this.persistAudit({
        traceId,
        ...named,
        actorRole,
        action,
        resourceType,
        success,
        latencyMs,
        metadataJson: {
          method,
          url: url.split('?')[0],
          query: redactedQuery(url),
          statusCode,
          ipAddress: request?.ip ?? null,
          userAgent: request?.headers?.['user-agent'] ?? null,
        },
      });
    };

    const handled$: Observable<any> =
      matched && db
        ? from(loadSnapshot(db, matched)).pipe(
            switchMap((state) => {
              before = state;
              return next.handle();
            }),
          )
        : next.handle();

    return handled$.pipe(
      tap(() => {
        const duration = Date.now() - now;
        this.logRequest(method, url, actorUserId, duration);
        auditNamed(true, response?.statusCode, duration);
        if (shouldAudit && matched && db) {
          void (async () => {
            const after = await loadSnapshot(db, matched, 1000);
            const changes =
              before !== undefined && after !== undefined ? diffForAudit(before, after) : null;
            await this.persistAudit({
              traceId,
              actorUserId: actorUserId as string,
              actorRole,
              action,
              resourceType,
              success: true,
              latencyMs: duration,
              metadataJson: {
                method,
                url: url.split('?')[0],
                query: redactedQuery(url),
                statusCode: response?.statusCode,
                ipAddress: request?.ip ?? null,
                userAgent: request?.headers?.['user-agent'] ?? null,
              },
              requestBody,
              domain: { entity: matched.rule.entity, before, after, changes },
            });
          })().catch((err) => this.logger.warn(`Failed to record audit changes: ${err?.message || err}`));
        } else if (shouldAudit) {
          void this.persistAudit({
            traceId,
            actorUserId: actorUserId as string,
            actorRole,
            action,
            resourceType,
            success: true,
            latencyMs: duration,
            metadataJson: {
              method,
              url: url.split('?')[0],
              query: redactedQuery(url),
              statusCode: response?.statusCode,
              ipAddress: request?.ip ?? null,
              userAgent: request?.headers?.['user-agent'] ?? null,
            },
            requestBody,
          });
        }
      }),
      catchError((err) => {
        const duration = Date.now() - now;
        auditNamed(false, this.failureStatus(err), duration);
        if (shouldAudit) {
          void this.persistAudit({
            traceId,
            actorUserId: actorUserId as string,
            actorRole,
            action,
            resourceType,
            success: false,
            latencyMs: duration,
            metadataJson: {
              method,
              url: url.split('?')[0],
              query: redactedQuery(url),
              statusCode: this.failureStatus(err),
              ipAddress: request?.ip ?? null,
              userAgent: request?.headers?.['user-agent'] ?? null,
            },
            requestBody,
          });
        }
        return throwError(() => err);
      }),
    );
  }
}
