import { BUCKET_NAME_RE, BUCKET_NAME_RULE, sameBucketName } from '../storage/bucket-names';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectRlsRunner } from '../project-db/project-rls-runner';
import { AuthUserEvent, onAuthUserEvent, onStorageObjectEvent, StorageObjectEvent } from '../../common/events/function-event-hooks';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { validateSlug } from './edge-functions.service';
import { auditFunctions } from './functions-audit';
import { FunctionEventsService, EventView } from './function-events.service';
import { inspectTable, installDbTrigger, removeDbTrigger, setDbTriggersPaused, TriggerInstallError } from './function-trigger-installer';
import {
  DEFAULT_MAX_ATTEMPTS,
  eventTypeOf,
  MAX_MAX_ATTEMPTS,
  MAX_TRIGGERS_PER_FUNCTION,
  MIN_MAX_ATTEMPTS,
  RESERVED_SCHEMAS,
  SOURCE_EVENTS,
  TRIGGER_SOURCES,
  TRIGGER_STATE,
  TriggerSource,
} from './function-triggers.constants';
import { coded } from '../../common/errors/coded';

export interface TriggerView {
  id: string;
  source: TriggerSource;
  events: string[];
  schema: string | null;
  table: string | null;
  bucket: string | null;
  keyColumns: string[];
  enabled: boolean;
  state: string;
  stateReason: string | null;
  maxAttempts: number;
  installedAt: string | null;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
  circuit: { open: boolean; until: string | null };
}

interface TriggerRow {
  id: string;
  projectId: string;
  functionId: string;
  source: string;
  events: string[];
  schemaName: string | null;
  tableName: string | null;
  bucket: string | null;
  keyColumns: string[];
  enabled: boolean;
  state: string;
  stateReason: string | null;
  maxAttempts: number;
  installedAt: Date | null;
  lastEventAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function badRequest(code: string, message: string): BadRequestException {
  return new BadRequestException({ statusCode: 400, code, message });
}

/** Postgres identifiers as a customer names them: 1-63 bytes, no NUL; quoted wherever they are used. */
function identifier(raw: unknown, what: string): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v || Buffer.byteLength(v) > 63 || /[\0-\x1f]/.test(v)) throw badRequest('INVALID_TABLE', `${what} must be a name of 1 to 63 bytes.`);
  return v;
}


export function parseEvents(source: TriggerSource, raw: unknown): string[] {
  const allowed = SOURCE_EVENTS[source];
  const list = raw === undefined ? [...allowed] : Array.isArray(raw) ? raw.map((x) => String(x).trim().toLowerCase()) : [];
  const out = [...new Set(list)];
  if (!out.length || out.some((e) => !allowed.includes(e))) {
    throw badRequest('INVALID_EVENTS', `events must be a non-empty list of: ${allowed.join(', ')}.`);
  }
  return allowed.filter((e) => out.includes(e));
}

function parseAttempts(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_MAX_ATTEMPTS || n > MAX_MAX_ATTEMPTS) {
    throw badRequest('INVALID_MAX_ATTEMPTS', `maxAttempts must be a whole number from ${MIN_MAX_ATTEMPTS} to ${MAX_MAX_ATTEMPTS}.`);
  }
  return n;
}

function installError(err: unknown): never {
  if (err instanceof TriggerInstallError) {
    if (err.code === 'DATABASE_UNREACHABLE') throw new ServiceUnavailableException({ statusCode: 503, code: err.code, message: err.message });
    if (err.code === 'TABLE_BUSY') throw new ConflictException({ statusCode: 409, code: err.code, message: err.message });
    throw badRequest(err.code, err.message);
  }
  throw err;
}

/**
 * Event triggers of Functions (Stage 16), control plane: which events of a project call which function.
 *
 *  - database: insert / update / delete of one table, through the outbox in the project database (installed when the
 *    trigger is created, removed with the last trigger; tables without a trigger are never touched).
 *  - storage: object created / deleted, optionally in one bucket (uploads and deletes through the platform's storage).
 *  - auth: user created, signed in, deleted (sign-ups, sign-ins and deletions through the platform's auth paths).
 *
 * Gates as everywhere in Functions (server switch and kill flag as 404, the caller's access, project switch,
 * suspension and plan as 403), plus EDGE_FUNCTION_TRIGGERS_ENABLED (off = 404). Changing a trigger needs the
 * credentials permission: it makes code run with the service key. Caps: MAX_TRIGGERS_PER_FUNCTION per function and a
 * per-plan count per project.
 */
@Injectable()
export class FunctionTriggersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FunctionTriggersService.name);
  private readonly unsubscribe: Array<() => void> = [];
  /** Storage and auth triggers that are on, by project and by realm; refreshed every 15 s, reloaded after a change here. */
  private cache: { at: number; storage: Map<string, TriggerRow[]>; auth: Map<string, TriggerRow[]> } | null = null;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly events: FunctionEventsService,
    @Optional() private readonly runner?: ProjectRlsRunner,
  ) {}

  onModuleInit(): void {
    this.unsubscribe.push(onAuthUserEvent((e) => void this.onAuth(e)));
    this.unsubscribe.push(onStorageObjectEvent((e) => void this.onStorage(e)));
  }

  onModuleDestroy(): void {
    for (const u of this.unsubscribe.splice(0)) u();
  }

  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    if (!this.events.enabled()) throw new NotFoundException(coded('FUNCTION_TRIGGERS_NOT_AVAILABLE', 'Function triggers are not available on this server.'));
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  private async fn(projectId: string, rawSlug: string): Promise<{ id: string; slug: string }> {
    const slug = validateSlug(rawSlug);
    const fn = await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true, slug: true } });
    if (!fn) throw new NotFoundException(coded('FUNCTION_NOT_FOUND', 'Function not found'));
    return fn;
  }

  private async row(projectId: string, functionId: string, id: string): Promise<TriggerRow> {
    const r = typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? await this.prisma.edgeFunctionTrigger.findFirst({ where: { id, projectId, functionId } }) : null;
    if (!r) throw new NotFoundException(coded('FUNCTION_TRIGGER_NOT_FOUND', 'Trigger not found'));
    return r as TriggerRow;
  }

  private async view(r: TriggerRow): Promise<TriggerView> {
    const b = await this.events.breakerOf(r.functionId);
    const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
    return {
      id: r.id,
      source: r.source as TriggerSource,
      events: r.events,
      schema: r.schemaName,
      table: r.tableName,
      bucket: r.bucket,
      keyColumns: r.keyColumns ?? [],
      enabled: r.enabled,
      state: r.state,
      stateReason: r.stateReason,
      maxAttempts: r.maxAttempts,
      installedAt: iso(r.installedAt),
      lastEventAt: iso(r.lastEventAt),
      createdAt: iso(r.createdAt)!,
      updatedAt: iso(r.updatedAt)!,
      circuit: { open: !!b, until: b?.openUntil ?? null },
    };
  }

  private changed(): void {
    this.cache = null;
    this.events.invalidate();
  }

  // ── CRUD ───────────────────────────────────────────────────────────────

  async list(projectId: string, slug: string, userId: string | undefined): Promise<TriggerView[]> {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    const rows = (await this.prisma.edgeFunctionTrigger.findMany({ where: { projectId, functionId: fn.id }, orderBy: { createdAt: 'asc' } })) as TriggerRow[];
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async create(projectId: string, slug: string, body: any, userId: string | undefined, via: 'session' | 'token' = 'session'): Promise<TriggerView> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const source = String(body?.source ?? '').toLowerCase() as TriggerSource;
    if (!TRIGGER_SOURCES.includes(source)) throw badRequest('INVALID_SOURCE', `source must be one of: ${TRIGGER_SOURCES.join(', ')}.`);
    const events = parseEvents(source, body?.events);
    const maxAttempts = parseAttempts(body?.maxAttempts, DEFAULT_MAX_ATTEMPTS);
    const enabled = body?.enabled === undefined ? true : body.enabled === true;

    let schemaName: string | null = null;
    let tableName: string | null = null;
    let bucket: string | null = null;
    if (source === 'database') {
      schemaName = body?.schema === undefined ? 'public' : identifier(body.schema, 'schema');
      tableName = identifier(body?.table, 'table');
      if (RESERVED_SCHEMAS.has(schemaName.toLowerCase()) || /^pg_/i.test(schemaName)) {
        throw badRequest('RESERVED_SCHEMA', `Tables in "${schemaName}" cannot have triggers; storage and auth have their own trigger sources.`);
      }
    } else if (source === 'storage') {
      if (body?.bucket !== undefined && body.bucket !== null && body.bucket !== '') {
        bucket = String(body.bucket).trim();
        if (!BUCKET_NAME_RE.test(bucket)) throw badRequest('INVALID_BUCKET', BUCKET_NAME_RULE);
      }
    }

    const perFunction = await this.prisma.edgeFunctionTrigger.count({ where: { functionId: fn.id } });
    if (perFunction >= MAX_TRIGGERS_PER_FUNCTION) throw badRequest('TOO_MANY_TRIGGERS', `A function can have at most ${MAX_TRIGGERS_PER_FUNCTION} triggers.`);
    const caps = await this.events.caps(projectId);
    const perProject = await this.prisma.edgeFunctionTrigger.count({ where: { projectId } });
    if (perProject >= caps.triggersPerProject) throw badRequest('TOO_MANY_TRIGGERS', `This plan allows ${caps.triggersPerProject} triggers per project.`);
    const same = await this.prisma.edgeFunctionTrigger.findFirst({ where: { functionId: fn.id, source, schemaName, tableName, bucket }, select: { id: true } });
    if (same) throw new ConflictException({ statusCode: 409, code: 'TRIGGER_EXISTS', message: 'This function already has a trigger for this source; change its events instead.' });

    let keyColumns: string[] = [];
    if (source === 'database') {
      if (!this.runner) throw new ServiceUnavailableException(coded('FUNCTION_DB_TRIGGERS_NOT_AVAILABLE', 'Database triggers are not available on this server.'));
      try {
        keyColumns = await inspectTable(this.runner, projectId, schemaName!, tableName!);
      } catch (err) {
        installError(err);
      }
    }
    const created = (await this.prisma.edgeFunctionTrigger.create({
      data: {
        projectId,
        functionId: fn.id,
        source,
        events,
        schemaName,
        tableName,
        bucket,
        keyColumns,
        enabled,
        maxAttempts,
        state: source === 'database' ? TRIGGER_STATE.PENDING : TRIGGER_STATE.ACTIVE,
        createdBy: userId ?? null,
      },
    })) as TriggerRow;
    let row = created;
    if (source === 'database') {
      try {
        await installDbTrigger(this.runner!, projectId, { id: created.id, schemaName: schemaName!, tableName: tableName!, events }, keyColumns, !enabled);
      } catch (err) {
        // Nothing half-made stays behind: the row goes, the trigger in the database was rolled back with its transaction.
        await this.prisma.edgeFunctionTrigger.delete({ where: { id: created.id } }).catch(() => undefined);
        installError(err);
      }
      row = (await this.prisma.edgeFunctionTrigger.update({ where: { id: created.id }, data: { state: TRIGGER_STATE.ACTIVE, installedAt: new Date() } })) as TriggerRow;
    }
    this.changed();
    void auditFunctions(this.prisma, this.logger, {
      userId,
      via,
      action: 'functions.trigger_create',
      projectId,
      metadata: { function: fn.slug, triggerId: row.id, source, events, schema: schemaName, table: tableName, bucket },
    });
    return this.view(row);
  }

  async update(projectId: string, slug: string, id: string, body: any, userId: string | undefined, via: 'session' | 'token' = 'session'): Promise<TriggerView> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const t = await this.row(projectId, fn.id, id);
    const source = t.source as TriggerSource;
    const events = body?.events === undefined ? t.events : parseEvents(source, body.events);
    const maxAttempts = parseAttempts(body?.maxAttempts, t.maxAttempts);
    const enabled = body?.enabled === undefined ? t.enabled : body.enabled === true;
    const data: Record<string, unknown> = { events, maxAttempts, enabled };
    if (source === 'database') {
      if (!this.runner) throw new ServiceUnavailableException(coded('FUNCTION_DB_TRIGGERS_NOT_AVAILABLE', 'Database triggers are not available on this server.'));
      const spec = { id: t.id, schemaName: t.schemaName!, tableName: t.tableName!, events };
      try {
        if (events.join() !== t.events.join() || t.state === TRIGGER_STATE.ERROR || t.state === TRIGGER_STATE.PENDING) {
          await installDbTrigger(this.runner, projectId, spec, t.keyColumns, !enabled);
          data.installedAt = new Date();
        } else if (enabled !== t.enabled || (enabled && t.state === TRIGGER_STATE.PAUSED)) {
          await setDbTriggersPaused(this.runner, projectId, [t.id], !enabled);
        }
      } catch (err) {
        installError(err);
      }
    }
    // Switching a trigger on again clears a pause (the backlog check pauses it again if the outbox is still full).
    data.state = enabled ? TRIGGER_STATE.ACTIVE : TRIGGER_STATE.PAUSED;
    data.stateReason = enabled ? null : 'disabled';
    const row = (await this.prisma.edgeFunctionTrigger.update({ where: { id: t.id }, data })) as TriggerRow;
    this.changed();
    void auditFunctions(this.prisma, this.logger, { userId, via, action: 'functions.trigger_update', projectId, metadata: { function: fn.slug, triggerId: t.id, events, enabled, maxAttempts } });
    return this.view(row);
  }

  async remove(projectId: string, slug: string, id: string, userId: string | undefined, via: 'session' | 'token' = 'session'): Promise<{ deleted: true }> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    const t = await this.row(projectId, fn.id, id);
    await this.uninstall(t);
    this.changed();
    void auditFunctions(this.prisma, this.logger, { userId, via, action: 'functions.trigger_delete', projectId, metadata: { function: fn.slug, triggerId: t.id, source: t.source } });
    return { deleted: true };
  }

  /** Removes one trigger: from the project database first (a database that cannot be reached keeps the row), then its rows. */
  private async uninstall(t: TriggerRow): Promise<void> {
    if (t.source === 'database' && t.schemaName && t.tableName && t.state !== TRIGGER_STATE.PENDING) {
      if (!this.runner) throw new ServiceUnavailableException(coded('FUNCTION_DB_TRIGGERS_NOT_AVAILABLE', 'Database triggers are not available on this server.'));
      try {
        await removeDbTrigger(this.runner, t.projectId, { id: t.id, schemaName: t.schemaName, tableName: t.tableName, events: t.events });
      } catch (err) {
        installError(err);
      }
    }
    await this.events.dropTriggerEvents(t.id);
    await this.prisma.edgeFunctionTrigger.delete({ where: { id: t.id } });
  }

  // ── Events: list, one, run again ───────────────────────────────────────

  async listEvents(projectId: string, slug: string, q: any, userId: string | undefined): Promise<EventView[]> {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    const status = typeof q?.status === 'string' && ['pending', 'running', 'delivered', 'dead', 'failed'].includes(q.status) ? q.status : undefined;
    const triggerId = typeof q?.trigger === 'string' && /^[0-9a-f-]{36}$/i.test(q.trigger) ? q.trigger : undefined;
    return this.events.list(projectId, fn.id, { status, triggerId, limit: Number(q?.limit) || undefined, before: typeof q?.before === 'string' ? q.before : undefined });
  }

  async getEvent(projectId: string, slug: string, id: string, userId: string | undefined): Promise<EventView> {
    await this.open(projectId, userId, false);
    const fn = await this.fn(projectId, slug);
    const v = /^[0-9a-f-]{36}$/i.test(String(id ?? '')) ? await this.events.get(projectId, fn.id, id) : null;
    if (!v) throw new NotFoundException(coded('FUNCTION_EVENT_NOT_FOUND', 'Event not found'));
    return v;
  }

  /** "Run again": one event by id, or `all` dead ones of the function. */
  async retry(projectId: string, slug: string, id: string | 'dead', userId: string | undefined, via: 'session' | 'token' = 'session'): Promise<{ retried: number }> {
    await this.open(projectId, userId, true);
    const fn = await this.fn(projectId, slug);
    if (id !== 'dead' && !/^[0-9a-f-]{36}$/i.test(String(id ?? ''))) throw new NotFoundException(coded('FUNCTION_EVENT_NOT_FOUND', 'Event not found'));
    const retried = await this.events.retry(projectId, fn.id, id === 'dead' ? 'dead' : [id]);
    if (id !== 'dead' && !retried) {
      const v = await this.events.get(projectId, fn.id, id);
      if (!v) throw new NotFoundException(coded('FUNCTION_EVENT_NOT_FOUND', 'Event not found'));
      throw new ConflictException({ statusCode: 409, code: 'EVENT_NOT_FINISHED', message: `This event is ${v.status}; only a delivered or failed event can run again.`, details: { status: v.status } });
    }
    void auditFunctions(this.prisma, this.logger, { userId, via, action: 'functions.events_retry', projectId, metadata: { function: fn.slug, event: id, retried } });
    return { retried };
  }

  // ── Storage and auth sources ───────────────────────────────────────────

  private async load(): Promise<void> {
    const rows = (await this.prisma.edgeFunctionTrigger.findMany({ where: { source: { in: ['storage', 'auth'] }, enabled: true } })) as TriggerRow[];
    const storage = new Map<string, TriggerRow[]>();
    const authByProject = new Map<string, TriggerRow[]>();
    for (const r of rows) {
      const m = r.source === 'storage' ? storage : authByProject;
      m.set(r.projectId, [...(m.get(r.projectId) ?? []), r]);
    }
    const auth = new Map<string, TriggerRow[]>();
    if (authByProject.size) {
      const projects = await this.prisma.project.findMany({ where: { id: { in: [...authByProject.keys()] }, status: 'ACTIVE' }, select: { id: true, keycloakRealm: true } });
      for (const p of projects as Array<{ id: string; keycloakRealm: string | null }>) if (p.keycloakRealm) auth.set(p.keycloakRealm, authByProject.get(p.id)!);
    }
    this.cache = { at: Date.now(), storage, auth };
  }

  private async current(): Promise<NonNullable<FunctionTriggersService['cache']>> {
    if (!this.cache || Date.now() - this.cache.at > 15_000) {
      this.loading ??= this.load().finally(() => (this.loading = null));
      if (!this.cache) await this.loading;
      else void this.loading.catch(() => undefined);
    }
    return this.cache!;
  }

  /** An auth user event: one queued event per matching trigger of the realm's project. Never throws. */
  async onAuth(e: AuthUserEvent): Promise<number> {
    try {
      if (!this.events.enabled()) return 0;
      const list = (await this.current()).auth.get(e.realm) ?? [];
      let n = 0;
      for (const t of list) {
        if (!t.events.includes(e.event)) continue;
        if (await this.events.enqueueTriggerEvent(t, eventTypeOf('auth', e.event), { userId: e.userId })) n++;
      }
      return n;
    } catch (err) {
      this.logger.warn(`Auth event ${e.event} not queued: ${(err as Error)?.message ?? err}`);
      return 0;
    }
  }

  /** A storage object event: one queued event per matching trigger of the project (bucket filter applied). Never throws. */
  async onStorage(e: StorageObjectEvent): Promise<number> {
    try {
      if (!this.events.enabled()) return 0;
      const list = (await this.current()).storage.get(e.projectId) ?? [];
      let n = 0;
      for (const t of list) {
        if (!t.events.includes(e.event) || (t.bucket && !sameBucketName(t.bucket, e.bucket))) continue;
        const data = { bucket: e.bucket, name: e.name, ...(e.size !== undefined ? { size: e.size } : {}), ...(e.contentType ? { contentType: e.contentType } : {}) };
        if (await this.events.enqueueTriggerEvent(t, eventTypeOf('storage', e.event), data)) n++;
      }
      return n;
    } catch (err) {
      this.logger.warn(`Storage event ${e.event} not queued: ${(err as Error)?.message ?? err}`);
      return 0;
    }
  }

  /**
   * A function was just deleted: its triggers go now, the database triggers off their tables included (#597), instead
   * of at the next reconcile. A trigger that cannot be removed yet (database unreachable, table busy) stays; the
   * reconcile retries it. Never throws, so a delete is never blocked by a trigger.
   */
  async removeForFunction(projectId: string, functionId: string): Promise<number> {
    if (!this.events.enabled()) return 0;
    let removed = 0;
    try {
      const rows = (await this.prisma.edgeFunctionTrigger.findMany({ where: { projectId, functionId } })) as TriggerRow[];
      for (const r of rows) {
        try {
          await this.uninstall(r);
          removed++;
        } catch (err) {
          this.logger.warn(`Trigger ${r.id} of the deleted function ${functionId} not removed yet (the next reconcile retries): ${(err as Error)?.message ?? err}`);
        }
      }
    } catch (err) {
      this.logger.warn(`Triggers of the deleted function ${functionId} not read: ${(err as Error)?.message ?? err}`);
    }
    if (removed) this.changed();
    return removed;
  }

  /**
   * Every 5 minutes on the leader: triggers of a function that was deleted, or of a project that is no longer active,
   * are removed (the database trigger too, when the project database can still be reached).
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcile(): Promise<number> {
    if (!this.events.enabled()) return 0;
    const rows = (await this.prisma.edgeFunctionTrigger.findMany({ take: 2000 })) as TriggerRow[];
    if (!rows.length) return 0;
    const fns = await this.prisma.edgeFunction.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.functionId))] }, deletedAt: null }, select: { id: true } });
    const live = new Set((fns as Array<{ id: string }>).map((f) => f.id));
    const projects = await this.prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.projectId))] } }, select: { id: true, status: true } });
    const status = new Map((projects as Array<{ id: string; status: string }>).map((p) => [p.id, p.status]));
    let removed = 0;
    for (const r of rows) {
      const projectGone = !status.has(r.projectId) || status.get(r.projectId) === 'DELETED';
      if (live.has(r.functionId) && !projectGone) continue;
      try {
        if (projectGone) {
          await this.events.dropTriggerEvents(r.id);
          await this.prisma.edgeFunctionTrigger.delete({ where: { id: r.id } });
        } else await this.uninstall(r);
        removed++;
      } catch (err) {
        this.logger.warn(`Trigger ${r.id} of a deleted function not removed yet: ${(err as Error)?.message ?? err}`);
      }
    }
    if (removed) this.changed();
    return removed;
  }
}
