import type { PoolClient } from 'pg';
import type { ProjectRlsRunner } from '../project-db/project-rls-runner';
import {
  attachTriggerSql,
  COUNT_OUTBOX_SQL,
  detachTriggerSql,
  ENSURE_OUTBOX_SQL,
  FORGET_TRIGGER_SQL,
  INSTALL_LOCK_SQL,
  OUTBOX_EXISTS_SQL,
  PAUSE_SQL,
  RESUME_SQL,
  TABLE_INFO_SQL,
  UNINSTALL_IF_UNUSED_SQL,
} from './function-triggers.sql';

/**
 * Installs and removes database triggers in a project's own database (Stage 16). Each change is one short transaction
 * with `lock_timeout` 3 s: attaching a trigger takes a brief lock on the table, and a table busy with a long
 * transaction makes the change fail ("try again") rather than queue every writer behind it.
 */

export class TriggerInstallError extends Error {
  constructor(
    readonly code: 'TABLE_NOT_FOUND' | 'NOT_A_TABLE' | 'PRIMARY_KEY_REQUIRED' | 'TABLE_BUSY' | 'PERMISSION_DENIED' | 'DATABASE_UNREACHABLE',
    message: string,
  ) {
    super(message);
  }
}

export interface DbTriggerSpec {
  id: string;
  schemaName: string;
  tableName: string;
  events: readonly string[];
}

async function tx<T>(c: PoolClient, fn: () => Promise<T>): Promise<T> {
  await c.query('BEGIN');
  try {
    await c.query(`SET LOCAL lock_timeout = '3s'`);
    await c.query(`SET LOCAL statement_timeout = '15s'`);
    const out = await fn();
    await c.query('COMMIT');
    return out;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

function mapPgError(err: any, what: string): never {
  if (err instanceof TriggerInstallError) throw err;
  const code = String(err?.code ?? '');
  if (code === '55P03' || code === '57014') throw new TriggerInstallError('TABLE_BUSY', `${what} is busy (a long transaction holds it); try again in a moment.`);
  if (code === '42501') throw new TriggerInstallError('PERMISSION_DENIED', `The project's database role may not add a trigger to ${what}.`);
  if (code === '42P01') throw new TriggerInstallError('TABLE_NOT_FOUND', `${what} does not exist.`);
  if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|timeout|terminat|Project not found or inactive/i.test(String(err?.message ?? ''))) {
    throw new TriggerInstallError('DATABASE_UNREACHABLE', 'The project database cannot be reached right now; try again shortly.');
  }
  throw err;
}

/** Primary-key columns of a table, after checking that it is a table (or a partitioned table) with a primary key. */
export async function inspectTable(runner: ProjectRlsRunner, projectId: string, schema: string, table: string): Promise<string[]> {
  const what = `"${schema}"."${table}"`;
  try {
    const { rows } = await runner.runAsOwner(projectId, (c) => c.query<{ kind: string; pk: string[] }>(TABLE_INFO_SQL, [schema, table]));
    const row = rows[0];
    if (!row) throw new TriggerInstallError('TABLE_NOT_FOUND', `${what} does not exist in the project database.`);
    if (row.kind !== 'r' && row.kind !== 'p') throw new TriggerInstallError('NOT_A_TABLE', `${what} is not a table (views and other relations cannot have row triggers).`);
    if (!row.pk?.length) throw new TriggerInstallError('PRIMARY_KEY_REQUIRED', `${what} has no primary key; a trigger sends the row's key, so the table needs one.`);
    return row.pk;
  } catch (err) {
    mapPgError(err, what);
  }
}

/** Creates the outbox when missing and (re)attaches this trigger; pauses it right away when it is switched off. */
export async function installDbTrigger(runner: ProjectRlsRunner, projectId: string, t: DbTriggerSpec, keyColumns: readonly string[], paused: boolean): Promise<void> {
  const what = `"${t.schemaName}"."${t.tableName}"`;
  try {
    await runner.runAsOwner(projectId, (c) =>
      tx(c, async () => {
        await c.query(INSTALL_LOCK_SQL);
        for (const q of ENSURE_OUTBOX_SQL) await c.query(q);
        for (const q of attachTriggerSql({ triggerId: t.id, schema: t.schemaName, table: t.tableName, events: t.events, keyColumns })) await c.query(q);
        if (paused) await c.query(PAUSE_SQL, [[t.id]]);
        else await c.query(RESUME_SQL, [[t.id]]);
      }),
    );
  } catch (err) {
    mapPgError(err, what);
  }
}

/** Detaches this trigger, forgets its waiting rows and removes the outbox when nothing uses it any more. */
export async function removeDbTrigger(runner: ProjectRlsRunner, projectId: string, t: DbTriggerSpec): Promise<void> {
  const what = `"${t.schemaName}"."${t.tableName}"`;
  try {
    await runner.runAsOwner(projectId, (c) =>
      tx(c, async () => {
        await c.query(INSTALL_LOCK_SQL);
        const exists = await c.query<{ ok: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`${quote(t.schemaName)}.${quote(t.tableName)}`]);
        if (exists.rows[0]?.ok) await c.query(detachTriggerSql({ triggerId: t.id, schema: t.schemaName, table: t.tableName }));
        const outbox = await c.query<{ ok: boolean }>(OUTBOX_EXISTS_SQL);
        if (outbox.rows[0]?.ok) for (const q of FORGET_TRIGGER_SQL) await c.query(q, [t.id]);
        await c.query(UNINSTALL_IF_UNUSED_SQL);
      }),
    );
  } catch (err) {
    mapPgError(err, what);
  }
}

/** Pause (the trigger function writes nothing) or resume triggers. No DDL, no table lock. */
export async function setDbTriggersPaused(runner: ProjectRlsRunner, projectId: string, ids: string[], paused: boolean): Promise<void> {
  if (!ids.length) return;
  await runner.runAsOwner(projectId, async (c) => {
    const outbox = await c.query<{ ok: boolean }>(OUTBOX_EXISTS_SQL);
    if (outbox.rows[0]?.ok) await c.query(paused ? PAUSE_SQL : RESUME_SQL, [ids]);
  });
}

/** Rows waiting in the outbox, counted up to `cap + 1`. */
export async function outboxBacklog(runner: ProjectRlsRunner, projectId: string, cap: number): Promise<number> {
  const { rows } = await runner.runAsOwner(projectId, (c) => c.query<{ n: number }>(COUNT_OUTBOX_SQL, [cap + 1]));
  return Number(rows[0]?.n ?? 0);
}

function quote(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}
