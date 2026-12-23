import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { Pool } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import type {
  DataChangeEvent,
  PolicySubscriber,
  RealtimeKind,
  SubscriberRole,
} from './realtime-data.types';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { projectDbPassword } from '../../common/pg/project-password';

export type RlsFilterMode = 'all' | 'jwt' | 'off';

/**
 * How a DELETE on a table with row-level security is delivered.
 * `policy` (default): the deleted row is checked against the table's SELECT
 * policies for each subscriber group, and only a subscriber that could read it
 * receives the event, with the whole deleted row (#429, #430).
 * `pk`: the former behaviour, every subscriber receives the primary key only.
 */
export type RlsDeleteMode = 'policy' | 'pk';

export interface TableMeta {
  /** Row-level security is enabled (or forced) on the table. */
  rls: boolean;
  /** Primary key columns, in index order; empty when the table has none. */
  pk: string[];
  /** Every column of the table, in order; absent when not read (older cache entries, tests). */
  cols?: string[];
  /**
   * SELECT privilege of the API roles that exist in the database: `table` is the
   * table-level grant; without it, `cols` lists the columns granted one by one.
   * A role missing here does not exist, so there is no grant to honour.
   */
  grants?: Partial<Record<SubscriberRole, { table: boolean; cols?: string[] | null }>>;
}

/** Which columns of a table a role may read: every one, none, or the listed ones. */
export type ColumnAccess = 'all' | 'none' | string[];

/** Claims that differ between two tokens of the same user and never carry policy meaning. */
const VOLATILE_CLAIMS = new Set(['exp', 'iat', 'nbf', 'jti', 'auth_time', 'session_state', 'sid', 'at_hash']);

/** Roles a policy check may SET LOCAL to. The service role is never checked. */
const CHECKABLE_ROLES: ReadonlySet<SubscriberRole> = new Set<SubscriberRole>(['anon', 'authenticated']);

const DEFAULT_META_TTL_MS = 60_000;
const POOL_IDLE_EVICT_MS = 2 * 60_000;
const BATCH_WINDOW_MS = 15;
const BATCH_MAX = 50;
const WARN_EVERY_MS = 10 * 60_000;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/**
 * Subscribers whose policy verdict is necessarily the same share one group:
 * same role, same claims once the per-token noise (expiry, token id, session)
 * is removed. Two tabs of one user therefore cost one check, not two.
 */
export function policyGroupOf(role: SubscriberRole, claims?: Record<string, unknown>): string {
  if (role === 'service_role') return 'service';
  const stable: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(claims ?? {})) {
    if (!VOLATILE_CLAIMS.has(k)) stable[k] = v;
  }
  return createHash('sha256').update(`${role}|${canonicalJson(stable)}`).digest('hex').slice(0, 32);
}

interface PendingCheck {
  pkValues: unknown[];
  /** The whole deleted row, for a check against the policies (DELETE). */
  row?: Record<string, unknown>;
  resolve: (visible: boolean) => void;
}

/** A table's SELECT policies that apply to one role, as SQL boolean expressions. */
interface RolePolicies {
  /** The role may SELECT from the table at all (table privilege). */
  canSelect: boolean;
  permissive: string[];
  restrictive: string[];
}

interface Batch {
  projectId: string;
  schema: string;
  table: string;
  role: SubscriberRole;
  claims: Record<string, unknown> | undefined;
  pk: string[];
  /** `select`: re-select live rows by key; `deleted`: evaluate the policies on rows that are gone. */
  mode: 'select' | 'deleted';
  pending: PendingCheck[];
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Applies a project's row-level security to realtime delivery.
 *
 * A change event carries the whole row; whether a given subscriber may see it
 * is a question only Postgres can answer, so for a table with RLS enabled the
 * changed row is re-selected under the subscriber's role with the subscriber's
 * claims — the same `SET LOCAL ROLE` + `request.jwt.claims` the REST data
 * plane uses — and delivered only where the select returns it. Tables without
 * RLS are left exactly as before: every candidate receives the event.
 *
 * The filter never adds a recipient; it only narrows. On any failure to decide
 * it withholds the event from the subscribers it could not decide for.
 */
@Injectable()
export class RealtimePolicyService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimePolicyService.name);
  private readonly mode: RlsFilterMode;
  private readonly deleteMode: RlsDeleteMode;
  /** Honour table and column SELECT grants for anon / authenticated (REALTIME_GRANT_FILTER, default on). */
  private readonly grantFilter: boolean;
  private readonly metaTtlMs: number;
  /** `${projectId}|${schema}.${table}|${role}` -> SELECT policies for the role, with fetch time. */
  private readonly policyCache = new Map<string, { policies: RolePolicies; at: number }>();

  /** `${projectId}|${schema}.${table}` → catalogue facts, with fetch time. */
  private readonly metaCache = new Map<string, { meta: TableMeta; at: number }>();
  private readonly poolCache = new Map<string, { pool: Pool; lastUsed: number }>();
  private readonly batches = new Map<string, Batch>();
  private readonly warnedAt = new Map<string, number>();
  private readonly evictTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const raw = (config.get<string>('REALTIME_RLS_FILTER') ?? 'all').toLowerCase();
    this.mode = raw === 'jwt' || raw === 'off' ? raw : 'all';
    this.deleteMode = (config.get<string>('REALTIME_RLS_DELETE') ?? '').toLowerCase() === 'pk' ? 'pk' : 'policy';
    const grantRaw = String(config.get<string>('REALTIME_GRANT_FILTER') ?? '').trim().toLowerCase();
    this.grantFilter = !['off', '0', 'false', 'no'].includes(grantRaw);
    const ttl = Number(config.get<string>('REALTIME_RLS_META_TTL_MS'));
    this.metaTtlMs = Number.isFinite(ttl) && ttl > 0 ? ttl : DEFAULT_META_TTL_MS;
    this.evictTimer = setInterval(() => this.evictIdlePools(), 60_000);
    (this.evictTimer as any).unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.evictTimer);
    for (const [id, entry] of this.poolCache) {
      entry.pool.end().catch(() => undefined);
      this.poolCache.delete(id);
    }
  }

  getMode(): RlsFilterMode {
    return this.mode;
  }

  getDeleteMode(): RlsDeleteMode {
    return this.deleteMode;
  }

  isGrantFilterOn(): boolean {
    return this.grantFilter;
  }

  /**
   * Decide who among `candidates` may receive `event`.
   *
   * Returns the subscribers to deliver to and the event to deliver. A DELETE on
   * an RLS table cannot be re-selected (the row is gone), so the deleted row is
   * checked against the table's SELECT policies instead, under each group's
   * role and claims; only the groups that could read it receive it, with the
   * whole row. With REALTIME_RLS_DELETE=pk the former behaviour applies: every
   * subscriber receives the primary key only.
   *
   * Then the table's SELECT grants apply to anon and authenticated subscribers
   * (with or without RLS): a role without SELECT on the table receives nothing,
   * a role granted only some columns receives the row with just those columns
   * (`perSubscriber`). The service role is never narrowed.
   */
  async filterByPolicy<S extends PolicySubscriber>(
    projectId: string,
    event: DataChangeEvent,
    candidates: S[],
  ): Promise<PolicyResult<S>> {
    const result = await this.filterByRls(projectId, event, candidates);
    if (!this.grantFilter) return result;
    return this.filterByGrants(projectId, result);
  }

  /** Narrow by table and column SELECT privilege; never widens. */
  private async filterByGrants<S extends PolicySubscriber>(projectId: string, result: PolicyResult<S>): Promise<PolicyResult<S>> {
    if (!result.deliverTo.some((s) => CHECKABLE_ROLES.has(s.role))) return result;
    const { event } = result;
    const schema = schemaFor(event.kind);
    const meta = await this.tableMeta(projectId, schema, event.entity);
    if (!meta) {
      this.warnOnce(`${projectId}|grants|${schema}.${event.entity}`,
        `could not read the grants of ${schema}.${event.entity} of project ${projectId}; events withheld from anon and authenticated subscribers`);
      return { ...result, deliverTo: result.deliverTo.filter((s) => !CHECKABLE_ROLES.has(s.role)) };
    }
    const deliverTo: S[] = [];
    let perSubscriber: Map<S, DataChangeEvent> | undefined = result.perSubscriber;
    for (const sub of result.deliverTo) {
      if (!CHECKABLE_ROLES.has(sub.role)) {
        deliverTo.push(sub);
        continue;
      }
      const access = columnAccessOf(meta, sub.role);
      if (access === 'all') {
        deliverTo.push(sub);
        continue;
      }
      if (access === 'none') continue;
      const base = eventFor(result, sub);
      // A row filter on a column the role cannot read would reveal its values.
      if (!filtersReadable(sub.filters, base, access)) continue;
      const reduced = keepColumns(base, access);
      deliverTo.push(sub);
      if (reduced !== base) {
        perSubscriber = perSubscriber ?? new Map<S, DataChangeEvent>();
        perSubscriber.set(sub, reduced);
      }
    }
    return { ...result, deliverTo, ...(perSubscriber ? { perSubscriber } : {}) };
  }

  private async filterByRls<S extends PolicySubscriber>(
    projectId: string,
    event: DataChangeEvent,
    candidates: S[],
  ): Promise<PolicyResult<S>> {
    if (this.mode === 'off' || candidates.length === 0) return { deliverTo: candidates, event };

    const passThrough: S[] = [];
    const checked: S[] = [];
    for (const sub of candidates) {
      if (sub.role === 'service_role') passThrough.push(sub);
      else if (sub.role === 'anon' && this.mode === 'jwt') passThrough.push(sub);
      else checked.push(sub);
    }
    if (checked.length === 0) return { deliverTo: candidates, event };

    const schema = schemaFor(event.kind);
    const meta = await this.tableMeta(projectId, schema, event.entity);
    if (!meta) {
      // Could not learn whether the table has RLS: withhold from those we
      // cannot decide for, never from those that need no decision.
      this.warnOnce(`${projectId}|meta|${schema}.${event.entity}`,
        `could not read catalogue facts for ${schema}.${event.entity} of project ${projectId}; events withheld from policy-checked subscribers`);
      return { deliverTo: passThrough, event };
    }
    if (!meta.rls) return { deliverTo: candidates, event };

    if (event.type === 'DELETE' && this.deleteMode === 'pk') {
      return { deliverTo: candidates, event: { ...event, old: pickPk(event.old, meta.pk) } };
    }

    // A DELETE from the database log of a table that keeps no previous values carries only the key: a
    // policy cannot be judged on it, so policy-checked subscribers do not receive it (fails closed).
    // The same holds for any DELETE whose old row lacks columns (SQL `RETURNING id`, a collection
    // delete the writer could not read back): a policy on a missing column would be judged on NULL,
    // which can admit a row its real values would refuse (#429).
    if (event.type === 'DELETE' && (event.oldKeyOnly || event.partial?.length)) return { deliverTo: passThrough, event };
    if (event.type === 'DELETE' && missingColumns(event.old, meta.cols).length) {
      // The cached column list may predate a dropped column: ask the catalogue once more.
      const current = await this.tableMeta(projectId, schema, event.entity, true);
      if (!current || missingColumns(event.old, current.cols).length) return { deliverTo: passThrough, event };
    }

    if (event.type === 'DELETE') {
      const old = event.old;
      if (!old) return { deliverTo: passThrough, event };
      const deliverTo = [...passThrough];
      await Promise.all(
        [...groupBy(checked).values()].map(async (members) => {
          const rep = members[0];
          const visible = await this.enqueue(
            { projectId, schema, table: event.entity, pk: meta.pk, role: rep.role, claims: rep.jwtClaims, mode: 'deleted' },
            { pkValues: [], row: old },
          );
          if (visible) deliverTo.push(...members);
        }),
      );
      return { deliverTo, event };
    }

    if (meta.pk.length === 0) {
      this.warnOnce(`${projectId}|nopk|${schema}.${event.entity}`,
        `${schema}.${event.entity} of project ${projectId} has row-level security but no primary key; realtime events are withheld from non-service subscribers`);
      return { deliverTo: passThrough, event };
    }

    const row = event.new;
    if (!row) return { deliverTo: passThrough, event };
    const pkValues = meta.pk.map((c) => row[c]);
    if (pkValues.some((v) => v === undefined)) return { deliverTo: passThrough, event };

    const groups = groupBy(checked);

    const deliverTo = [...passThrough];
    const checkedVisible = new Set<S>();
    await Promise.all(
      [...groups.values()].map(async (members) => {
        const rep = members[0];
        const visible = await this.isVisible(projectId, schema, event.entity, meta.pk, pkValues, rep.role, rep.jwtClaims);
        if (visible) {
          deliverTo.push(...members);
          for (const m of members) checkedVisible.add(m);
        }
      }),
    );
    // The policy was judged on the NEW row only. An UPDATE from the database log of a table that keeps
    // previous values (REPLICA IDENTITY FULL) carries the whole OLD row, which this subscriber may not have
    // been allowed to read (a draft before it was published, a row before it changed owner). Policy-checked
    // subscribers therefore get only the primary key in `old`; the service role keeps the whole row.
    if (event.type === 'UPDATE' && checkedVisible.size > 0 && hasMoreThanKey(event.old, meta.pk)) {
      return { deliverTo, event, checkedEvent: { ...event, old: pickPk(event.old, meta.pk) }, checked: checkedVisible };
    }
    return { deliverTo, event };
  }

  // ── Visibility checks (batched per group) ────────────────

  private isVisible(
    projectId: string,
    schema: string,
    table: string,
    pk: string[],
    pkValues: unknown[],
    role: SubscriberRole,
    claims: Record<string, unknown> | undefined,
  ): Promise<boolean> {
    return this.enqueue({ projectId, schema, table, pk, role, claims, mode: 'select' }, { pkValues });
  }

  private enqueue(
    spec: Omit<Batch, 'pending' | 'timer'>,
    check: Omit<PendingCheck, 'resolve'>,
  ): Promise<boolean> {
    const { projectId, schema, table, role, claims, mode } = spec;
    if (!CHECKABLE_ROLES.has(role)) return Promise.resolve(false);
    const key = `${projectId}|${schema}.${table}|${policyGroupOf(role, claims)}|${mode}`;
    return new Promise<boolean>((resolve) => {
      let batch = this.batches.get(key);
      if (!batch) {
        batch = { ...spec, pending: [], timer: null };
        this.batches.set(key, batch);
      }
      batch.pending.push({ ...check, resolve });
      if (batch.pending.length >= BATCH_MAX) {
        this.flush(key);
      } else if (!batch.timer) {
        batch.timer = setTimeout(() => this.flush(key), BATCH_WINDOW_MS);
      }
    });
  }

  private flush(key: string): void {
    const batch = this.batches.get(key);
    if (!batch) return;
    this.batches.delete(key);
    if (batch.timer) clearTimeout(batch.timer);
    void this.runBatch(batch);
  }

  private async runBatch(batch: Batch): Promise<void> {
    const { pending } = batch;
    if (batch.mode === 'deleted') {
      let seen: boolean[];
      try {
        seen = await this.deletedVisible(batch);
      } catch (err: any) {
        this.warnOnce(`${batch.projectId}|delcheck|${batch.schema}.${batch.table}|${batch.role}`,
          `policy check of a deleted row failed for ${batch.schema}.${batch.table} of project ${batch.projectId} as ${batch.role}: ${err?.message}; the DELETE event is withheld from that role`);
        for (const p of pending) p.resolve(false);
        return;
      }
      pending.forEach((p, i) => p.resolve(seen[i] === true));
      return;
    }
    // Keys that Postgres may print differently than the event does (times above all) are matched by value.
    const byValue = pending.filter((p) => p.pkValues.some(needsValueMatch));
    const byText = byValue.length ? pending.filter((p) => !byValue.includes(p)) : pending;
    let visible: Set<string>;
    let matched: Set<PendingCheck>;
    try {
      visible = byText.length ? await this.selectVisible({ ...batch, pending: byText }) : new Set();
      matched = byValue.length ? await this.selectVisibleByValue({ ...batch, pending: byValue }) : new Set();
    } catch (err: any) {
      this.warnOnce(`${batch.projectId}|check|${batch.schema}.${batch.table}|${batch.role}`,
        `policy check failed for ${batch.schema}.${batch.table} of project ${batch.projectId} as ${batch.role}: ${err?.message}` +
          (err?.code === '42501'
            ? ` — the project may predate the RLS bootstrap; run POST /projects/${batch.projectId}/ensure-rls-bootstrap`
            : ''));
      for (const p of pending) p.resolve(false);
      return;
    }
    for (const p of byText) p.resolve(visible.has(pkKey(p.pkValues)));
    for (const p of byValue) p.resolve(matched.has(p));
  }

  /**
   * The visibility check for keys that hold a time. An event carries a time to the millisecond while the
   * column keeps microseconds, so the row is looked up in its millisecond. Another row may share it: the rows
   * are counted as the owner and again under the role, and the event is delivered only when the role sees
   * every one of them. `row_security = off` makes the owner's count fail rather than leave rows out.
   */
  private async selectVisibleByValue(batch: Batch): Promise<Set<PendingCheck>> {
    const { schema, table, pk, pending, role, claims } = batch;
    for (const ident of [schema, table, ...pk]) {
      if (!IDENT_RE.test(ident)) throw new Error(`invalid identifier "${ident}"`);
    }
    const params: unknown[] = [];
    const bind = (v: unknown) => `$${params.push(v)}`;
    const counts = pending.map((p, i) => {
      const where = pk.map((c, k) => {
        const v = p.pkValues[k];
        const from = bind(v);
        const until = millisecondAfter(v);
        // The equality also covers a `date` column, where both ends are the same day.
        return until === null ? `"${c}" = ${from}` : `("${c}" = ${from} OR ("${c}" >= ${from} AND "${c}" < ${bind(until)}))`;
      });
      return `(SELECT count(*) FROM "${schema}"."${table}" WHERE ${where.join(' AND ')})::int AS n${i}`;
    });
    const sql = `SELECT ${counts.join(', ')}`;

    const pool = await this.getPool(batch.projectId);
    const client = await pool.connect();
    try {
      // One snapshot for both counts.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query('SET LOCAL row_security = off');
      const all = (await client.query(sql, params)).rows[0] as Record<string, number>;
      await client.query('SET LOCAL row_security = on');
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims ?? {})]);
      await client.query(`SELECT set_config('request.jwt.role', $1, true)`, [role]);
      await client.query(`SET LOCAL ROLE "${role}"`);
      const seen = (await client.query(sql, params)).rows[0] as Record<string, number>;
      return new Set(pending.filter((_, i) => seen[`n${i}`] > 0 && seen[`n${i}`] === all[`n${i}`]));
    } finally {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* noop */
      }
      client.release();
    }
  }

  /** One transaction under the group's role: which of the pending rows are selectable. */
  private async selectVisible(batch: Batch): Promise<Set<string>> {
    const { schema, table, pk, pending, role, claims } = batch;
    for (const ident of [schema, table, ...pk]) {
      if (!IDENT_RE.test(ident)) throw new Error(`invalid identifier "${ident}"`);
    }
    const params: unknown[] = [];
    const tuples = pending.map((p) => {
      const placeholders = p.pkValues.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return pk.length === 1 ? placeholders[0] : `(${placeholders.join(', ')})`;
    });
    const cols = pk.map((c) => `"${c}"`).join(', ');
    const selectCols = pk.map((c, i) => `"${c}"::text AS c${i}`).join(', ');
    const lhs = pk.length === 1 ? cols : `(${cols})`;
    const sql = `SELECT ${selectCols} FROM "${schema}"."${table}" WHERE ${lhs} IN (${tuples.join(', ')})`;

    const pool = await this.getPool(batch.projectId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Claims first, as the owner; then the role (see SqlService.runWithRole).
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims ?? {})]);
      await client.query(`SELECT set_config('request.jwt.role', $1, true)`, [role]);
      await client.query(`SET LOCAL ROLE "${role}"`);
      const res = await client.query(sql, params);
      const out = new Set<string>();
      for (const r of res.rows as Record<string, unknown>[]) {
        out.add(pkKey(pk.map((_, i) => r[`c${i}`])));
      }
      return out;
    } finally {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* noop */
      }
      client.release();
    }
  }

  /**
   * Whether each deleted row would have been readable by the batch's role.
   *
   * The row no longer exists, so it cannot be selected through row-level
   * security. Instead the table's SELECT policies for the role are evaluated
   * on the row itself, rebuilt from its JSON with the table's own row type, in
   * a read-only transaction under the role and claims: permissive policies
   * OR-ed, restrictive ones AND-ed, as Postgres combines them. No permissive
   * policy, or no SELECT privilege, means not visible. Any error means not
   * visible (the caller withholds the event).
   */
  private async deletedVisible(batch: Batch): Promise<boolean[]> {
    const { schema, table, pending, role, claims } = batch;
    for (const ident of [schema, table]) {
      if (!IDENT_RE.test(ident)) throw new Error(`invalid identifier "${ident}"`);
    }
    const policies = await this.rolePolicies(batch.projectId, schema, table, role);
    if (!policies.canSelect || policies.permissive.length === 0) return pending.map(() => false);

    const condition = [
      `(${policies.permissive.map((q) => `(${q})`).join(' OR ')})`,
      ...policies.restrictive.map((q) => `(${q})`),
    ].join(' AND ');
    // The alias is the table's own name, so a policy that names its columns
    // as `table.column` reads the rebuilt row.
    const sql =
      `SELECT "${table}".__bf_ord AS ord FROM (SELECT r.*, o.ord AS __bf_ord` +
      ` FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS o(doc, ord),` +
      ` LATERAL jsonb_populate_record(NULL::"${schema}"."${table}", o.doc) AS r) AS "${table}"` +
      ` WHERE ${condition}`;
    const docs = JSON.stringify(pending.map((p) => toJsonRow(p.row ?? {})));

    const pool = await this.getPool(batch.projectId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims ?? {})]);
      await client.query(`SELECT set_config('request.jwt.role', $1, true)`, [role]);
      await client.query(`SET LOCAL ROLE "${role}"`);
      const res = await client.query(sql, [docs]);
      const hit = new Set((res.rows as Array<{ ord: unknown }>).map((r) => Number(r.ord)));
      return pending.map((_, i) => hit.has(i + 1));
    } finally {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* noop */
      }
      client.release();
    }
  }

  /** The SELECT policies of a table that apply to `role`, and whether it may select at all; cached. */
  private async rolePolicies(projectId: string, schema: string, table: string, role: SubscriberRole): Promise<RolePolicies> {
    const key = `${projectId}|${schema}.${table}|${role}`;
    const cached = this.policyCache.get(key);
    const now = Date.now();
    if (cached && now - cached.at < this.metaTtlMs) return cached.policies;
    const pool = await this.getPool(projectId);
    const res = await pool.query(
      `WITH t AS (
         SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2
       )
       SELECT has_table_privilege($3, t.oid, 'SELECT') AS can_select,
              COALESCE((SELECT json_agg(json_build_object('permissive', p.polpermissive,
                                                          'qual', pg_get_expr(p.polqual, p.polrelid)))
                          FROM pg_policy p
                         WHERE p.polrelid = t.oid
                           AND p.polcmd IN ('r', '*')
                           AND p.polqual IS NOT NULL
                           AND (0 = ANY (p.polroles)
                                OR EXISTS (SELECT 1 FROM unnest(p.polroles) AS r(oid)
                                            WHERE r.oid <> 0 AND pg_has_role($3, r.oid, 'MEMBER')))),
                       '[]'::json) AS policies
         FROM t`,
      [schema, table, role],
    );
    const row = res.rows[0] as { can_select: boolean; policies: Array<{ permissive: boolean; qual: string }> } | undefined;
    const list = Array.isArray(row?.policies) ? row!.policies : [];
    const policies: RolePolicies = {
      canSelect: !!row?.can_select,
      permissive: list.filter((p) => p.permissive && typeof p.qual === 'string').map((p) => p.qual),
      restrictive: list.filter((p) => !p.permissive && typeof p.qual === 'string').map((p) => p.qual),
    };
    this.policyCache.set(key, { policies, at: now });
    return policies;
  }

  // ── Catalogue facts ──────────────────────────────────────

  /**
   * RLS flag, primary key and columns of a table, cached; `null` when it could not be read.
   * `fresh` reads the catalogue again unless the cached answer is under a second old.
   */
  async tableMeta(projectId: string, schema: string, table: string, fresh = false): Promise<TableMeta | null> {
    const key = `${projectId}|${schema}.${table}`;
    const cached = this.metaCache.get(key);
    const now = Date.now();
    if (cached && now - cached.at < (fresh ? 1_000 : this.metaTtlMs)) return cached.meta;
    try {
      const pool = await this.getPool(projectId);
      const res = await pool.query(
        `SELECT (c.relrowsecurity OR c.relforcerowsecurity) AS rls,
                COALESCE((SELECT array_agg(a.attname::text ORDER BY k.ord)
                            FROM pg_index i
                            JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
                            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
                           WHERE i.indrelid = c.oid AND i.indisprimary), '{}'::text[]) AS pk,
                COALESCE((SELECT array_agg(a.attname::text ORDER BY a.attnum)
                            FROM pg_attribute a
                           WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped), '{}'::text[]) AS cols,
                COALESCE((SELECT json_object_agg(r.rolname, json_build_object(
                                   'table', has_table_privilege(r.oid, c.oid, 'SELECT'),
                                   'cols', CASE WHEN has_table_privilege(r.oid, c.oid, 'SELECT') THEN NULL ELSE
                                     (SELECT COALESCE(json_agg(a.attname::text ORDER BY a.attnum), '[]'::json)
                                        FROM pg_attribute a
                                       WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                                         AND has_column_privilege(r.oid, c.oid, a.attnum, 'SELECT')) END))
                            FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')), '{}'::json) AS grants
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, table],
      );
      const row = res.rows[0] as { rls: boolean; pk: string[]; cols?: string[]; grants?: TableMeta['grants'] } | undefined;
      // A table that no longer exists cannot have policies; deliver as before.
      const meta: TableMeta = row
        ? {
            rls: !!row.rls,
            pk: row.pk ?? [],
            ...(Array.isArray(row.cols) && row.cols.length ? { cols: row.cols } : {}),
            ...(row.grants && typeof row.grants === 'object' ? { grants: row.grants } : {}),
          }
        : { rls: false, pk: [] };
      this.metaCache.set(key, { meta, at: now });
      return meta;
    } catch (err: any) {
      this.logger.debug(`tableMeta failed for ${key}: ${err?.message}`);
      // A stale answer beats no answer: the flag rarely changes.
      return cached?.meta ?? null;
    }
  }

  /** Forget cached catalogue facts (tests, or a future policy-editor hook). */
  invalidate(projectId?: string): void {
    if (!projectId) {
      this.metaCache.clear();
      this.policyCache.clear();
      return;
    }
    for (const cache of [this.metaCache, this.policyCache] as Map<string, unknown>[]) {
      for (const key of cache.keys()) {
        if (key.startsWith(`${projectId}|`)) cache.delete(key);
      }
    }
  }

  // ── Pools ────────────────────────────────────────────────

  private async getPool(projectId: string): Promise<Pool> {
    const cached = this.poolCache.get(projectId);
    if (cached) {
      cached.lastUsed = Date.now();
      return cached.pool;
    }
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { dbHost: true, dbPort: true, dbUser: true, dbPassword: true, dbName: true },
    });
    if (!project) throw new Error('project not found or inactive');
    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: projectDbPassword(this.prisma, projectId, project.dbPassword),
      database: project.dbName,
      // Small on purpose: a policy check is one indexed lookup, and a project
      // pays for these connections only while it has checked subscribers.
      max: 2,
      statement_timeout: 2_000,
      idleTimeoutMillis: 30_000,
    });
    pool.on('error', (err) => this.logger.debug(`policy pool error for ${projectId}: ${err.message}`));
    this.poolCache.set(projectId, { pool, lastUsed: Date.now() });
    return pool;
  }

  private evictIdlePools(): void {
    const now = Date.now();
    for (const [id, entry] of this.poolCache) {
      if (now - entry.lastUsed > POOL_IDLE_EVICT_MS) {
        this.poolCache.delete(id);
        entry.pool.end().catch((err) => this.logger.debug(`pool end failed for ${id}: ${err.message}`));
      }
    }
  }

  private warnOnce(key: string, message: string): void {
    const last = this.warnedAt.get(key) ?? 0;
    const now = Date.now();
    if (now - last < WARN_EVERY_MS) return;
    this.warnedAt.set(key, now);
    this.logger.warn(message);
  }
}

/** What filterByPolicy decides: who receives the event, and which copy. */
export interface PolicyResult<S> {
  deliverTo: S[];
  event: DataChangeEvent;
  /** The copy for the subscribers in `checked` (UPDATE `old` reduced to the key). */
  checkedEvent?: DataChangeEvent;
  checked?: Set<S>;
  /** A copy for one subscriber (columns its role may not read removed); wins over `checkedEvent`. */
  perSubscriber?: Map<S, DataChangeEvent>;
}

/** The event a subscriber receives from a policy result. */
export function eventFor<S>(result: PolicyResult<S>, sub: S): DataChangeEvent {
  const own = result.perSubscriber?.get(sub);
  if (own) return own;
  return result.checkedEvent && result.checked?.has(sub) ? result.checkedEvent : result.event;
}

/** The columns `role` may read, from the cached catalogue facts. */
export function columnAccessOf(meta: TableMeta, role: SubscriberRole): ColumnAccess {
  const g = meta.grants?.[role];
  if (!g) return 'all';
  if (g.table) return 'all';
  const cols = Array.isArray(g.cols) ? g.cols.filter((c) => typeof c === 'string') : [];
  return cols.length > 0 ? cols : 'none';
}

function pickColumns(row: Record<string, unknown> | null, cols: string[]): Record<string, unknown> | null {
  if (!row) return row;
  const out: Record<string, unknown> = {};
  for (const c of cols) if (c in row) out[c] = row[c];
  return out;
}

/** The event with only `cols` left in `new`, `old` and `partial`; the same object when nothing is removed. */
export function keepColumns(event: DataChangeEvent, cols: string[]): DataChangeEvent {
  const allowed = new Set(cols);
  const extra = (row: Record<string, unknown> | null) => !!row && Object.keys(row).some((k) => !allowed.has(k));
  const partialExtra = event.partial?.some((c) => !allowed.has(c)) ?? false;
  if (!extra(event.new) && !extra(event.old) && !partialExtra) return event;
  const out: DataChangeEvent = { ...event, new: pickColumns(event.new, cols), old: pickColumns(event.old, cols) };
  if (event.partial) {
    const partial = event.partial.filter((c) => allowed.has(c));
    if (partial.length > 0) out.partial = partial;
    else delete out.partial;
  }
  return out;
}

/** Every column a subscriber's row filters read is one its role may read. */
function filtersReadable(filters: ReadonlyArray<{ column: string }> | undefined, event: DataChangeEvent, cols: string[]): boolean {
  if (!filters?.length) return true;
  const row = event.new ?? event.old ?? {};
  // A filter on a name the row does not carry reads the document column of a collection.
  return filters.every((f) => cols.includes(f.column in row ? f.column : 'data'));
}

function schemaFor(kind: RealtimeKind): string {
  return kind === 'collection' ? 'nosql' : 'public';
}

/** The table's columns a row does not carry; none when the columns are unknown. */
export function missingColumns(row: Record<string, unknown> | null, cols: string[] | undefined): string[] {
  if (!cols?.length) return [];
  if (!row) return [...cols];
  return cols.filter((c) => !(c in row));
}

function hasMoreThanKey(row: Record<string, unknown> | null, pk: string[]): boolean {
  if (!row) return false;
  return Object.keys(row).some((c) => !pk.includes(c));
}

function pickPk(row: Record<string, unknown> | null, pk: string[]): Record<string, unknown> | null {
  if (!row || pk.length === 0) return null;
  const out: Record<string, unknown> = {};
  for (const c of pk) if (c in row) out[c] = row[c];
  return out;
}

function groupBy<S extends PolicySubscriber>(subs: S[]): Map<string, S[]> {
  const groups = new Map<string, S[]>();
  for (const sub of subs) {
    const list = groups.get(sub.policyGroup);
    if (list) list.push(sub);
    else groups.set(sub.policyGroup, [sub]);
  }
  return groups;
}

/** A row as node-postgres returned it, made JSON Postgres can read back into the row type. */
function toJsonRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = Buffer.isBuffer(v) ? '\\x' + v.toString('hex') : v;
  }
  return out;
}

/** A time as JSON writes it (an event that travelled between instances): cut to the millisecond, UTC. */
const JSON_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Whether Postgres may print a key value differently than the event does: times, padded text, bytes, arrays. */
function needsValueMatch(v: unknown): boolean {
  if (typeof v === 'string') return /^\d{4,}-\d{2}-\d{2}/.test(v) || v.endsWith(' ');
  return typeof v === 'object' && v !== null;
}

/** The end of the millisecond a time was cut to, in the form it came in; null for any other value. */
function millisecondAfter(v: unknown): Date | string | null {
  if (v instanceof Date) return new Date(v.getTime() + 1);
  if (typeof v === 'string' && JSON_TIME_RE.test(v)) {
    const at = Date.parse(v);
    return Number.isNaN(at) ? null : new Date(at + 1).toISOString();
  }
  return null;
}

function pkKey(values: unknown[]): string {
  return JSON.stringify(values.map((v) => (v === null || v === undefined ? null : String(v))));
}
