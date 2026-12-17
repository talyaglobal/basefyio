import { Client } from 'pg';
import { platformPgSsl } from '../../../common/pg/pg-ssl';
import { assertSlotName, type ReplicationTarget } from './replication-connection';
import { WAL_SLOT_PREFIX } from './wal.constants';

/**
 * Slot housekeeping over ordinary (non-replication) superuser connections, shared by the decoder, the
 * lifecycle holds and the slot guard. None of it deletes a WAL file: dropping a slot only lets Postgres
 * recycle WAL at its next checkpoint (plan 2.6).
 */

export type AdminTarget = Omit<ReplicationTarget, 'database'>;

export interface WalSlotRow {
  slot_name: string;
  database: string | null;
  temporary: boolean;
  active: boolean;
  active_pid: number | null;
  wal_status: string | null;
  /** WAL between the server's current position and the slot's restart_lsn. */
  retained_bytes: number;
  confirmed_flush_lsn: string | null;
}

export async function withAdmin<T>(target: AdminTarget, database: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database,
    ssl: (target.ssl ?? platformPgSsl(target.host)) as any,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
    // Superuser inside a customer database: a database-level search_path set by the customer must not
    // redirect a catalogue name, function or operator to one of theirs (security tick 2026-12-16).
    options: '-c search_path=pg_catalog',
  } as any);
  c.on('error', () => undefined);
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => undefined);
  }
}

/** Every slot this feature owns (`bf_rt_%`), cluster-wide. */
export async function listWalSlots(c: Client): Promise<WalSlotRow[]> {
  const r = await c.query(
    `SELECT slot_name, database, temporary, active, active_pid, wal_status,
            COALESCE(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn), 0)::float8 AS retained_bytes,
            confirmed_flush_lsn::text
       FROM pg_replication_slots
      WHERE slot_type = 'logical' AND slot_name LIKE $1`,
    [`${WAL_SLOT_PREFIX.replace(/_/g, '\\_')}%`],
  );
  return r.rows.map((row: any) => ({ ...row, retained_bytes: Number(row.retained_bytes) || 0 }));
}

/**
 * Drop one of our slots: terminate the walsender holding it, then drop it from inside its own database
 * (a logical slot can only be dropped there). Returns false when the slot was already gone.
 */
export async function dropWalSlot(target: AdminTarget, slot: string, database: string): Promise<boolean> {
  assertSlotName(slot);
  return withAdmin(target, database, async (c) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const r = await c.query(`SELECT active_pid FROM pg_replication_slots WHERE slot_name = $1`, [slot]);
      if (r.rowCount === 0) return false;
      const pid = r.rows[0].active_pid as number | null;
      if (pid) {
        await c.query('SELECT pg_terminate_backend($1)', [pid]);
        await new Promise((res) => setTimeout(res, 200 * (attempt + 1)));
        continue;
      }
      try {
        await c.query('SELECT pg_drop_replication_slot($1)', [slot]);
        return true;
      } catch (err: any) {
        // 42704: gone meanwhile; 55006: became active again between the read and the drop.
        if (err?.code === '42704') return false;
        if (err?.code !== '55006') throw err;
      }
    }
    throw new Error(`slot ${slot} stayed in use after five attempts`);
  });
}

/** Drop every one of our slots that lives in `database` (before a rename, drop or restore). */
export async function dropWalSlotsInDatabase(c: Pick<Client, 'query'>, target: AdminTarget, database: string): Promise<string[]> {
  const r = await c.query(
    `SELECT slot_name FROM pg_replication_slots WHERE slot_type = 'logical' AND database = $1 AND slot_name LIKE $2`,
    [database, `${WAL_SLOT_PREFIX.replace(/_/g, '\\_')}%`],
  );
  const dropped: string[] = [];
  for (const row of r.rows as { slot_name: string }[]) {
    if (await dropWalSlot(target, row.slot_name, database)) dropped.push(row.slot_name);
  }
  return dropped;
}
