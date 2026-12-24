import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { escapeLike } from '../../common/utils/escape-like';
import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { AuditLog, Prisma, User, UserRole } from '@prisma/client';
import { AuditSinkService } from '../../common/audit/audit-sink.service';
import { toAuditEvent } from '../../common/audit/audit-event';
import { escapeHtml } from '../email/html-to-text';
import { rootAlertCode } from '../../common/text-codes/console-texts';
import { codeBeside } from '../../common/text-codes/screen-text-codes';

type Severity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

function formatUserLabel(u: Pick<User, 'id' | 'email' | 'firstName' | 'lastName'> | null | undefined): string {
  if (!u) return 'Unknown user';
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  if (name) return `${name} (${u.email})`;
  return u.email;
}


interface CaptureRootActionParams {
  traceId: string;
  actorUserId: string;
  actorRole?: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  severity?: Severity;
  success: boolean;
  latencyMs: number;
  beforeJson?: Prisma.InputJsonValue | null;
  afterJson?: Prisma.InputJsonValue | null;
  metadataJson?: Prisma.InputJsonValue | null;
}

/** Which ROOT alerts a list shows: open (not done yet), resolved (done) or all. */
export type RootAlertStatus = 'open' | 'resolved' | 'all';

export const ROOT_ALERT_NOTE_MAX = 500;

export interface RootAlertCounts {
  unread: number;
  open: number;
  resolved: number;
  /** Open alerts per severity, e.g. { CRITICAL: 1, HIGH: 3 }. */
  openBySeverity: Record<string, number>;
}

/** Anything unknown or missing is `open`, the default view; `done` is accepted for `resolved`. */
export function parseRootAlertStatus(v: string | undefined | null): RootAlertStatus {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'resolved' || s === 'done') return 'resolved';
  if (s === 'all') return 'all';
  return 'open';
}

function rootAlertStatusWhere(status: RootAlertStatus): Prisma.RootAlertWhereInput {
  if (status === 'open') return { isResolved: false };
  if (status === 'resolved') return { isResolved: true };
  return {};
}

/** Accepts `YYYY-MM-DD` or a full ISO datetime; anything else is ignored instead of a 500. */
function parseAuditBound(v: string | undefined, endOfDay: boolean): Date | null {
  if (!v) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(v);
  const d = new Date(dateOnly ? `${v}T${endOfDay ? '23:59:59.999' : '00:00:00'}Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

@Injectable()
export class ObservabilityService {
  private readonly logger = new Logger(ObservabilityService.name);
  private readonly counters = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    @Optional() private readonly auditSink?: AuditSinkService,
  ) {}

  private incrementMetric(key: string) {
    this.counters.set(key, (this.counters.get(key) || 0) + 1);
  }

  private async createRootAlert(
    kind: string,
    severity: Severity,
    title: string,
    message: string,
    relatedAuditLogId?: string,
  ) {
    const alert = await this.prisma.rootAlert.create({
      data: {
        kind,
        severity,
        title,
        message,
        relatedAuditLogId: relatedAuditLogId || null,
      },
    });

    const roots = await this.prisma.user.findMany({
      where: { role: UserRole.ROOT },
      select: { email: true },
    });
    const html = `
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(message)}</p>
      <p><strong>Severity:</strong> ${escapeHtml(severity)}</p>
      <p><strong>Alert Id:</strong> ${escapeHtml(alert.id)}</p>
      <p><strong>Time:</strong> ${new Date(alert.createdAt).toISOString()}</p>
    `;
    await Promise.all(
      roots
        .map((u) => u.email)
        .filter((v): v is string => !!v)
        .map((to) =>
          this.email.sendRawHtml(to, `[ROOT Alert] ${title}`, html).catch((err) => {
            this.logger.warn(`ROOT alert mail to a ROOT user failed (${kind}): ${err?.message ?? err}`);
            return null;
          }),
        ),
    );
  }

  /**
   * Whether a failed audit row counts towards REPEATED_FAILED_PRIVILEGED_ACTIONS. Denials (401,
   * 403), rate limits (429) and server errors (>= 500) do; plain client errors (400, 404, 409,
   * 413, 415, 422 ...) are a caller's mistake, not probing, and do not. A row without an HTTP
   * status (a failed root action, an MCP tool call) counts.
   */
  static countsAsPrivilegeFailure(metadataJson: unknown): boolean {
    const raw = (metadataJson as { statusCode?: unknown } | null | undefined)?.statusCode;
    const code = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
    if (!Number.isFinite(code)) return true;
    return code === 401 || code === 403 || code === 429 || code >= 500;
  }

  private static readonly FAILED_ACTIONS_WINDOW_MS = 10 * 60 * 1000;
  private static readonly FAILED_ACTIONS_THRESHOLD = 3;
  private static readonly HIGH_RISK_COOLDOWN_MS = 60 * 60 * 1000;

  private async evaluateAlertRules(params: CaptureRootActionParams, auditLogId: string) {
    if (!params.success) {
      const kind = 'REPEATED_FAILED_PRIVILEGED_ACTIONS';
      const since = new Date(Date.now() - ObservabilityService.FAILED_ACTIONS_WINDOW_MS);
      // One actor's failures in ten minutes are few, and (actor_user_id, created_at) is indexed.
      const failed = await this.prisma.auditLog.findMany({
        where: { actorUserId: params.actorUserId, success: false, createdAt: { gte: since } },
        select: { metadataJson: true },
        take: 1000,
      });
      const failedCount = failed.filter((r) => ObservabilityService.countsAsPrivilegeFailure(r.metadataJson)).length;
      if (failedCount < ObservabilityService.FAILED_ACTIONS_THRESHOLD) return;

      const actor = await this.prisma.user.findUnique({
        where: { id: params.actorUserId },
        select: { id: true, email: true, firstName: true, lastName: true },
      });
      const message =
        `${formatUserLabel(actor)} (${params.actorUserId}) produced ${failedCount} failed privileged actions in the last 10 minutes ` +
        `(denied 401/403, rate-limited 429, server errors 5xx and failed root actions; plain client errors are not counted).`;
      // One open alert per actor and kind per window: a burst updates its count instead of
      // raising (and mailing) a new alert for every failing row.
      const open = await this.prisma.rootAlert.findFirst({
        where: { kind, isRead: false, createdAt: { gte: since }, message: { contains: `(${params.actorUserId})` } },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (open) {
        await this.prisma.rootAlert.update({ where: { id: open.id }, data: { message } });
        return;
      }
      await this.createRootAlert(kind, 'HIGH', 'Repeated failed privileged actions', message, auditLogId);
      return;
    }

    const highRiskAction =
      params.action === 'AUTH_ROLE_UPDATED_TO_ROOT' ||
      params.action === 'BILLING_PLAN_DELETED' ||
      params.action === 'AUTH_USER_DEACTIVATED';
    if (highRiskAction) {
      const ids = [params.actorUserId, params.resourceId].filter((x): x is string => !!x);
      const users = await this.prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, email: true, firstName: true, lastName: true },
      });
      const byId = new Map(users.map((u) => [u.id, u] as const));
      const actorLabel = formatUserLabel(byId.get(params.actorUserId));
      const resourcePart =
        params.resourceType?.toLowerCase() === 'user' && params.resourceId
          ? `${formatUserLabel(byId.get(params.resourceId))} (${params.resourceId})`
          : `${params.resourceType}:${params.resourceId || '-'}`;
      const message =
        `${params.action} — by ${actorLabel} (${params.actorUserId}) on ${resourcePart}. ` +
        'If this was not planned, open the audit log entry and review the actor\'s role and sessions.';
      // The actor is a ROOT user doing their own work, so repeats of one action by one actor
      // (a bulk deactivation) share a single open alert for an hour instead of mailing every ROOT
      // user per row. The first one is still CRITICAL and mailed; the audit log keeps every row.
      const since = new Date(Date.now() - ObservabilityService.HIGH_RISK_COOLDOWN_MS);
      const open = await this.prisma.rootAlert.findFirst({
        where: {
          kind: 'HIGH_RISK_ROOT_ACTION',
          isRead: false,
          createdAt: { gte: since },
          message: { startsWith: `${params.action} — by ${actorLabel} (${params.actorUserId})` },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (open) {
        await this.prisma.rootAlert.update({
          where: { id: open.id },
          data: { message: `${message} Repeated within the last hour; every action is in the audit log.` },
        });
        return;
      }
      await this.createRootAlert('HIGH_RISK_ROOT_ACTION', 'CRITICAL', 'High-risk ROOT action detected', message, auditLogId);
    }
  }

  async captureRootAction(params: CaptureRootActionParams) {
    const actor = await this.prisma.user.findUnique({
      where: { id: params.actorUserId },
      select: { role: true },
    });
    const actorRole = params.actorRole || actor?.role || 'UNKNOWN';
    if (actorRole !== UserRole.ROOT) {
      return null;
    }

    this.incrementMetric(`root_action_total:${params.action}:${params.success ? 'success' : 'fail'}`);
    this.incrementMetric(`root_action_latency_bucket_ms:${Math.ceil(params.latencyMs / 100) * 100}`);
    if (!params.success) {
      this.incrementMetric('root_action_failed_total');
    }

    const defaultBefore: Prisma.InputJsonValue = {
      audit: 'basefyio.root_action',
      snapshot: 'before',
      note: 'No explicit before state was supplied; use action, resource, and Metadata for context.',
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
    };
    const defaultAfter: Prisma.InputJsonValue = {
      audit: 'basefyio.root_action',
      snapshot: 'after',
      success: params.success,
      latencyMs: params.latencyMs,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
    };

    const row = await this.prisma.auditLog.create({
      data: {
        traceId: params.traceId,
        actorUserId: params.actorUserId,
        actorRole,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId || null,
        severity: params.severity || 'MEDIUM',
        success: params.success,
        beforeJson: params.beforeJson != null ? params.beforeJson : defaultBefore,
        afterJson: params.afterJson != null ? params.afterJson : defaultAfter,
        metadataJson: {
          latencyMs: params.latencyMs,
          // an absent value is left out; Prisma.JsonNull inside a JSON object is stored as the string "JsonNull"
          ...(params.metadataJson != null ? { metadata: params.metadataJson } : {}),
        } as Prisma.InputJsonValue,
      },
    });

    try {
      this.auditSink?.enqueue(
        toAuditEvent({
          id: row.id,
          createdAt: row.createdAt,
          source: 'root_action',
          traceId: row.traceId,
          actorUserId: row.actorUserId,
          actorRole: row.actorRole,
          action: row.action,
          resourceType: row.resourceType,
          resourceId: row.resourceId,
          severity: row.severity,
          success: row.success,
          latencyMs: params.latencyMs,
        }),
      );
    } catch (err: any) {
      this.logger.warn(`Failed to forward root action audit: ${err?.message || err}`);
    }

    await this.evaluateAlertRules(params, row.id);
    return row;
  }

  /**
   * Readable actor and target labels for audit rows: users by name, project-key actors
   * ("project:<id>[/user:<sub>]") and team/project targets by their names, never a bare id.
   */
  private async entityLabels(rows: Array<Pick<AuditLog, 'actorUserId' | 'resourceType' | 'resourceId'>>) {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const keyActor = (id: string | null | undefined) => /^project:([0-9a-f-]{36})(?:\/user:(.+))?$/i.exec(id ?? '');
    const kind = (t: string | null | undefined) => String(t ?? '').toLowerCase();
    const userIds = new Set<string>();
    const teamIds = new Set<string>();
    const projectIds = new Set<string>();
    for (const r of rows) {
      const k = keyActor(r.actorUserId);
      if (k) {
        projectIds.add(k[1]);
        if (k[2]) userIds.add(k[2]);
      } else if (r.actorUserId) userIds.add(r.actorUserId);
      if (!r.resourceId) continue;
      const t = kind(r.resourceType);
      if (t === 'user') userIds.add(r.resourceId);
      else if (t === 'team' && uuid.test(r.resourceId)) teamIds.add(r.resourceId);
      else if ((t === 'project' || t === 'projects') && uuid.test(r.resourceId)) projectIds.add(r.resourceId);
    }
    const [users, teams, projects] = await Promise.all([
      userIds.size
        ? this.prisma.user.findMany({
            where: { id: { in: [...userIds] } },
            select: { id: true, email: true, firstName: true, lastName: true, role: true },
          })
        : [],
      teamIds.size
        ? this.prisma.team.findMany({ where: { id: { in: [...teamIds] } }, select: { id: true, name: true } })
        : [],
      projectIds.size
        ? this.prisma.project.findMany({ where: { id: { in: [...projectIds] } }, select: { id: true, name: true } })
        : [],
    ]);
    const userBy = new Map(users.map((u) => [u.id, u] as const));
    const teamBy = new Map(teams.map((t) => [t.id, t.name] as const));
    const projectBy = new Map(projects.map((p) => [p.id, p.name] as const));
    const userLabel = (id: string) => formatUserLabel(userBy.get(id)) + ` · id ${id}`;
    return {
      actorRole: (id: string): string | null => userBy.get(id)?.role ?? null,
      actor: (id: string): string => {
        const k = keyActor(id);
        if (!k) return userLabel(id);
        const via = k[2] ? ` (as ${formatUserLabel(userBy.get(k[2]))})` : '';
        return `Project key · ${projectBy.get(k[1]) ?? 'deleted project'}${via}`;
      },
      resource: (type: string | null | undefined, id: string | null | undefined): string | null => {
        if (!id) return null;
        const t = kind(type);
        if (t === 'user') return userLabel(id);
        if (t === 'team') return `Team: ${teamBy.get(id) ?? id}`;
        if (t === 'project' || t === 'projects') return `Project: ${projectBy.get(id) ?? id}`;
        return `${type}: ${id}`;
      },
    };
  }

  private async attachUserLabelsToAuditLogs(rows: AuditLog[]) {
    if (rows.length === 0) return [];
    const labels = await this.entityLabels(rows);
    return rows.map((r) => ({
      ...r,
      // Rows written before the role claim was read say UNKNOWN; the user record knows better.
      actorRole: r.actorRole === 'UNKNOWN' ? (labels.actorRole(r.actorUserId) ?? r.actorRole) : r.actorRole,
      actorDisplayName: labels.actor(r.actorUserId),
      resourceDisplayName: labels.resource(r.resourceType, r.resourceId),
    }));
  }

  async listRootAlerts(limit = 100, status: RootAlertStatus = 'open') {
    const alerts = await this.prisma.rootAlert.findMany({
      where: rootAlertStatusWhere(status),
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number.isFinite(limit) ? Math.floor(limit) : 100, 1), 200),
    });
    const resolverIds = [...new Set(alerts.map((a) => a.resolvedById).filter((id): id is string => !!id))];
    const resolvers = resolverIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: resolverIds } },
          select: { id: true, email: true, firstName: true, lastName: true },
        })
      : [];
    const resolverName = new Map(
      resolvers.map((u) => [u.id, [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email] as const),
    );
    const auditIds = alerts.map((a) => a.relatedAuditLogId).filter((id): id is string => !!id);
    const audits = auditIds.length
      ? await this.prisma.auditLog.findMany({ where: { id: { in: auditIds } } })
      : [];
    const auditById = new Map(audits.map((x) => [x.id, x] as const));
    const labels = audits.length ? await this.entityLabels(audits) : null;
    return alerts.map((alert) => {
      const audit = alert.relatedAuditLogId ? auditById.get(alert.relatedAuditLogId) : undefined;
      return {
        ...alert,
        ...codeBeside('titleCode', rootAlertCode, alert.title),
        ...codeBeside('messageCode', rootAlertCode, alert.message),
        relatedActorDisplay: audit && labels ? labels.actor(audit.actorUserId) : null,
        relatedTargetDisplay: audit && labels ? labels.resource(audit.resourceType, audit.resourceId) : null,
        resolvedByDisplay: alert.resolvedById ? (resolverName.get(alert.resolvedById) ?? 'Deleted user') : null,
      };
    });
  }

  async markRootAlertRead(alertId: string) {
    return this.prisma.rootAlert.update({
      where: { id: alertId },
      data: { isRead: true },
    });
  }

  /** Counts for the tabs and the shell badge: unread, open (not done), done, and open ones per severity. */
  async rootAlertCounts(): Promise<RootAlertCounts> {
    const [unread, resolved, bySeverity] = await Promise.all([
      this.prisma.rootAlert.count({ where: { isRead: false } }),
      this.prisma.rootAlert.count({ where: { isResolved: true } }),
      this.prisma.rootAlert.groupBy({ by: ['severity'], where: { isResolved: false }, _count: { _all: true } }),
    ]);
    const openBySeverity: Record<string, number> = {};
    let open = 0;
    for (const g of bySeverity) {
      const n = g._count?._all ?? 0;
      openBySeverity[g.severity] = n;
      open += n;
    }
    return { unread, open, resolved, openBySeverity };
  }

  /** Marks an alert done (and read); `note` is an optional short remark of what was done. */
  async resolveRootAlert(alertId: string, actorUserId: string, note?: string | null) {
    const trimmed = typeof note === 'string' ? note.trim() : '';
    if (trimmed.length > ROOT_ALERT_NOTE_MAX) {
      throw new BadRequestException(`The note can be at most ${ROOT_ALERT_NOTE_MAX} characters.`);
    }
    return this.updateRootAlert(alertId, {
      isResolved: true,
      isRead: true,
      resolvedAt: new Date(),
      resolvedById: actorUserId,
      resolutionNote: trimmed || null,
    });
  }

  /** Opens a done alert again; it stays read. */
  async reopenRootAlert(alertId: string) {
    return this.updateRootAlert(alertId, {
      isResolved: false,
      resolvedAt: null,
      resolvedById: null,
      resolutionNote: null,
    });
  }

  /** Marks every read alert that is still open as done. */
  async resolveReadRootAlerts(actorUserId: string) {
    const out = await this.prisma.rootAlert.updateMany({
      where: { isRead: true, isResolved: false },
      data: { isResolved: true, resolvedAt: new Date(), resolvedById: actorUserId },
    });
    return { count: out.count };
  }

  private async updateRootAlert(alertId: string, data: Prisma.RootAlertUpdateInput) {
    try {
      return await this.prisma.rootAlert.update({ where: { id: alertId }, data });
    } catch (err: any) {
      if (err?.code === 'P2025') throw new NotFoundException('Alert not found');
      throw err;
    }
  }

  private static readonly AUDIT_PAGE_MAX = 100;
  /** Highest page number read (100 million rows deep at the largest page size); keeps the offset an integer Prisma takes. */
  private static readonly AUDIT_PAGE_LAST = 1_000_000;
  /** Time budget of the exact count; past it the estimate is used. */
  private static readonly AUDIT_COUNT_TIMEOUT_MS = 3_000;
  /** Time budget of one page of rows (index on created_at: normally milliseconds). */
  private static readonly AUDIT_ROWS_TIMEOUT_MS = 10_000;
  /**
   * A text search with no start date looks at this many days back. `action` and `resource_type` have no trigram
   * index, so an open-ended search scanned the whole table and ended in 503 after the statement timeout (#6).
   */
  static readonly AUDIT_SEARCH_DEFAULT_DAYS = 7;

  /**
   * Run `fn` in a transaction with a local statement_timeout, so a slow audit query
   * fails fast instead of holding a pool connection until the proxy gives up.
   * Without `$transaction` (unit tests) it runs on the client directly.
   */
  private async withStatementTimeout<T>(ms: number, fn: (tx: PrismaService) => Promise<T>): Promise<T> {
    const prisma: any = this.prisma;
    if (typeof prisma.$transaction !== 'function') return fn(this.prisma);
    return prisma.$transaction(
      async (tx: any) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.floor(ms)}`);
        return fn(tx);
      },
      { timeout: ms + 2_000, maxWait: 5_000 },
    );
  }

  /** Exact count within the time budget, else the table estimate (unfiltered) or null. */
  private async boundedAuditCount(
    where: Record<string, unknown>,
    unfiltered: boolean,
  ): Promise<{ total: number | null; exact: boolean }> {
    try {
      const total = await this.withStatementTimeout(ObservabilityService.AUDIT_COUNT_TIMEOUT_MS, (tx) =>
        tx.auditLog.count({ where }),
      );
      return { total, exact: true };
    } catch (err: any) {
      this.logger.warn(`Audit log count over budget, using an estimate: ${err?.message ?? err}`);
    }
    if (unfiltered) {
      try {
        const rows: Array<{ n: number | bigint | null }> = await (this.prisma as any).$queryRawUnsafe(
          `SELECT reltuples::bigint AS n FROM pg_class WHERE oid = 'audit_logs'::regclass`,
        );
        const n = Number(rows?.[0]?.n ?? 0);
        if (n > 0) return { total: n, exact: false };
      } catch {
        // fall through to the lower bound
      }
    }
    // Unknown: the page works it out from what it reads.
    return { total: null, exact: false };
  }

  async listAuditLogs(opts: {
    page?: number;
    limit?: number;
    search?: string;
    severity?: string;
    success?: string;
    dateFrom?: string;
    dateTo?: string;
    /** Snapshot cut-off from the first page: rows written since do not shift later pages. */
    asOf?: string;
  } = {}) {
    // A NaN here reached Prisma, which refuses it, and the page answered 503 (2026-12-19).
    const finite = (v: number | undefined, fallback: number) => (v !== undefined && Number.isFinite(v) ? Math.floor(v) : fallback);
    const take = Math.min(Math.max(finite(opts.limit, 50), 1), ObservabilityService.AUDIT_PAGE_MAX);
    const asOfDate = opts.asOf ? new Date(opts.asOf) : new Date();
    const asOf = Number.isNaN(asOfDate.getTime()) ? new Date() : asOfDate;

    const where: Record<string, unknown> = {};
    const andConditions: Record<string, unknown>[] = [{ createdAt: { lte: asOf } }];

    // Severity filter
    if (opts.severity && opts.severity !== 'ALL') {
      andConditions.push({ severity: opts.severity });
    }

    // Success filter
    if (opts.success === 'SUCCESS') {
      andConditions.push({ success: true });
    } else if (opts.success === 'FAILED') {
      andConditions.push({ success: false });
    }

    // Date range
    const from = parseAuditBound(opts.dateFrom, false);
    if (from) andConditions.push({ createdAt: { gte: from } });
    const to = parseAuditBound(opts.dateTo, true);
    if (to) andConditions.push({ createdAt: { lte: to } });

    // A text search with no start date reads the last AUDIT_SEARCH_DEFAULT_DAYS days only, counted back from the
    // end of the range (the snapshot time when there is no end), so every page of one search sees the same window.
    // The answer names the window so the page can say so.
    let defaultWindow: { from: string; days: number } | null = null;
    if (opts.search?.trim() && !from) {
      const days = ObservabilityService.AUDIT_SEARCH_DEFAULT_DAYS;
      const start = new Date((to ?? asOf).getTime() - days * 86_400_000);
      andConditions.push({ createdAt: { gte: start } });
      defaultWindow = { from: start.toISOString(), days };
    }

    // Search (action, traceId, actorUserId, resourceType, resourceId)
    if (opts.search?.trim()) {
      const q = escapeLike(opts.search.trim());
      // Actors are stored as ids; match them by e-mail or name through the user table.
      const actors = await this.prisma.user.findMany({
        where: {
          OR: [
            { email: { contains: q, mode: 'insensitive' } },
            { firstName: { contains: q, mode: 'insensitive' } },
            { lastName: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
        take: 200,
      });
      // Resources are stored as ids too; match projects, teams and API tokens by name (#188).
      const byName = { where: { name: { contains: q, mode: 'insensitive' as const } }, select: { id: true }, take: 100 };
      const resourceIds = (
        await Promise.all([
          this.prisma.project.findMany(byName),
          this.prisma.team.findMany(byName),
          this.prisma.platformApiToken.findMany(byName),
        ])
      ).flatMap((found) => found.map((x) => x.id));
      andConditions.push({
        OR: [
          ...(actors && actors.length ? [{ actorUserId: { in: actors.map((u) => u.id) } }] : []),
          { action: { contains: q, mode: 'insensitive' } },
          { resourceType: { contains: q, mode: 'insensitive' } },
          // trace, actor and resource ids are uuids or hex strings: a substring scan over them
          // only makes sense for a term that can be part of one. Every extra ILIKE column is
          // evaluated on every row of the range, which made text searches time out (#428).
          ...(/^[0-9a-f-]{4,}$/i.test(opts.search.trim())
            ? [
                { traceId: { contains: q, mode: 'insensitive' as const } },
                { actorUserId: { contains: q, mode: 'insensitive' as const } },
                { resourceId: { contains: q, mode: 'insensitive' as const } },
              ]
            : []),
          ...(resourceIds.length ? [{ resourceId: { in: resourceIds } }] : []),
        ],
      });
    }

    if (andConditions.length > 0) {
      where.AND = andConditions;
    }

    // An exact count over millions of rows took longer than the proxy waits, so the
    // page answered 503 and never loaded (#304). The count gets a time budget; past it
    // the planner's estimate is shown instead (`totalExact: false`).
    const counted = await this.boundedAuditCount(where, !opts.search && andConditions.length === 1);
    let total = counted.total ?? 0;
    let totalPages = Math.max(Math.ceil(total / take), 1);
    const requested = Math.min(Math.max(finite(opts.page, 1), 1), ObservabilityService.AUDIT_PAGE_LAST);
    const page = counted.total === null ? requested : Math.min(requested, totalPages);
    const skip = (page - 1) * take;
    // A deep offset walks every skipped row; in the second half read from the oldest end instead.
    // Only with an exact total: from an estimate the offset from the oldest end would be wrong.
    const fromOldest = counted.exact && skip > total / 2;
    const size = counted.exact ? Math.min(take, total - skip) : take;
    let rows: AuditLog[];
    const readStarted = Date.now();
    try {
      rows = await this.withStatementTimeout(ObservabilityService.AUDIT_ROWS_TIMEOUT_MS, (tx) =>
        tx.auditLog.findMany({
          where,
          orderBy: { createdAt: fromOldest ? 'asc' : 'desc' },
          take: Math.max(size, 0),
          skip: fromOldest ? total - skip - size : skip,
        }),
      );
    } catch (err: any) {
      // Which budget ran out (statement_timeout ~10 s, pool wait 5 s, transaction 12 s) and for what
      // filter shape; the search text itself is not logged.
      this.logger.error(
        `Audit log page could not be read after ${Date.now() - readStarted} ms ` +
          `(${err?.code ?? err?.name ?? 'error'}; page ${page}, limit ${take}, search ${opts.search ? 'yes' : 'no'}, ` +
          `severity ${opts.severity ?? '-'}, success ${opts.success ?? '-'}, from ${opts.dateFrom ?? '-'}, to ${opts.dateTo ?? '-'}, ` +
          `count ${counted.exact ? 'exact' : counted.total === null ? 'unknown' : 'estimate'}): ${String(err?.message ?? err).split('\n').filter((l) => l.trim()).pop() ?? ''}`,
      );
      throw new ServiceUnavailableException(
        'The audit log could not be read in time. Narrow the date range or the search and retry.',
      );
    }
    if (fromOldest) rows = rows.reverse();
    if (counted.total === null) {
      // No estimate for a filtered list: as far as this page reaches, plus one page when it is full.
      total = skip + rows.length;
      totalPages = page + (rows.length === take ? 1 : 0);
    }

    const enriched = await this.attachUserLabelsToAuditLogs(rows);
    return {
      data: enriched,
      total,
      totalExact: counted.exact,
      page,
      limit: take,
      totalPages,
      asOf: asOf.toISOString(),
      /** Set when a text search had no start date: the window that was applied. Null otherwise. */
      defaultWindow,
    };
  }

  async getAuditLogById(id: string) {
    const row = await this.prisma.auditLog.findUnique({ where: { id } });
    if (!row) return null;
    const enriched = await this.attachUserLabelsToAuditLogs([row]);
    return enriched[0] ?? null;
  }
}

