import { createHash } from 'crypto';
import type { DataChangeEvent, RealtimeKind } from '../realtime-data.types';
import type { CommittedTransaction, RawChange, RelationInfo } from './change-sink';
import { decodeTuple, defaultParsers, keyOf, type TypeParsers } from './pg-value-codec';
import { lsnToString } from './pgoutput-parser';
import { WAL_LIMITS, WAL_SCHEMA_KIND } from './wal.constants';

/**
 * One committed transaction from the log -> the `DataChangeEvent`s the API path would have published
 * (plan 2.5). Pure: no I/O. The sink decides which entities are bound and fills unchanged values.
 */

export interface MappedEvent {
  channel: string;
  event: DataChangeEvent;
  /** Replica-identity columns of the row (to read back values the log did not carry). */
  key: Record<string, unknown> | null;
}

export interface MapResult {
  events: MappedEvent[];
  /** `kind:entity` -> changes not turned into events (per-transaction cap). */
  skipped: Record<string, number>;
  /** `kind:entity` of tables emptied with TRUNCATE (no row events exist for it). */
  truncated: string[];
}

export interface MapOptions {
  parsers?: TypeParsers;
  /** Only these `kind:entity` channels become events; absent = all in the two published schemas. */
  wanted?: (kind: RealtimeKind, entity: string) => boolean;
  maxPerEntity?: number;
  maxEventBytes?: number;
}

/** Deterministic id: the same change read twice (a restarted stream) carries the same id. */
export function walEventId(projectId: string, commitLsn: bigint, index: number): string {
  const h = createHash('sha256').update(`${projectId}|${lsnToString(commitLsn)}|${index}`).digest('hex');
  // Shaped like a UUID (version nibble 5, variant 10xx) so clients that expect one are not surprised.
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function kindOf(rel: RelationInfo): RealtimeKind | null {
  return Object.prototype.hasOwnProperty.call(WAL_SCHEMA_KIND, rel.schema) ? WAL_SCHEMA_KIND[rel.schema] : null;
}

function byteSize(v: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(v) ?? '');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

export function mapTransaction(tx: CommittedTransaction, opts: MapOptions = {}): MapResult {
  const parsers = opts.parsers ?? defaultParsers;
  const maxPer = opts.maxPerEntity ?? WAL_LIMITS.changesPerTxPerEntity;
  const maxBytes = opts.maxEventBytes ?? WAL_LIMITS.maxEventBytes;
  const commitTimestamp = tx.commitTime.toISOString();
  const events: MappedEvent[] = [];
  const skipped: Record<string, number> = {};
  const truncated: string[] = [];
  const perEntity = new Map<string, number>();

  for (const [qualified, n] of Object.entries(tx.dropped ?? {})) {
    const [schema, ...rest] = qualified.split('.');
    const kind = Object.prototype.hasOwnProperty.call(WAL_SCHEMA_KIND, schema) ? WAL_SCHEMA_KIND[schema] : null;
    if (kind) skipped[`${kind}:${rest.join('.')}`] = (skipped[`${kind}:${rest.join('.')}`] ?? 0) + n;
  }

  tx.changes.forEach((change: RawChange, index: number) => {
    if (change.op === 'truncate') {
      for (const rel of change.relations) {
        const kind = kindOf(rel);
        if (kind && (!opts.wanted || opts.wanted(kind, rel.name))) truncated.push(`${kind}:${rel.name}`);
      }
      return;
    }
    const rel = change.relation;
    const kind = kindOf(rel);
    if (!kind) return;
    if (opts.wanted && !opts.wanted(kind, rel.name)) return;
    const channel = `${kind}:${rel.name}`;
    const count = (perEntity.get(channel) ?? 0) + 1;
    perEntity.set(channel, count);
    if (count > maxPer) {
      skipped[channel] = (skipped[channel] ?? 0) + 1;
      return;
    }

    const base = {
      eventId: walEventId(tx.projectId, tx.commitLsn, index),
      kind,
      entity: rel.name,
      commitTimestamp,
    };
    let event: DataChangeEvent;

    if (change.op === 'insert') {
      const n = decodeTuple(rel.columns, change.new, parsers);
      event = { ...base, type: 'INSERT', new: n.row, old: null, ...(n.unchanged.length ? { partial: n.unchanged } : {}) };
    } else if (change.op === 'update') {
      const n = decodeTuple(rel.columns, change.new, parsers);
      let old: Record<string, unknown> | null;
      if (change.oldKind === 'O' && change.old) {
        const o = decodeTuple(rel.columns, change.old, parsers);
        old = o.row;
        // Identity FULL: an unchanged large value is in the old row.
        for (const c of n.unchanged) if (c in o.row) n.row[c] = o.row[c];
        n.unchanged = n.unchanged.filter((c) => !(c in o.row));
      } else if (change.oldKind === 'K' && change.old) {
        old = keyOf(rel.columns, decodeTuple(rel.columns, change.old, parsers).row);
      } else {
        old = keyOf(rel.columns, n.row);
      }
      event = { ...base, type: 'UPDATE', new: n.row, old, ...(n.unchanged.length ? { partial: n.unchanged } : {}) };
    } else {
      const o = decodeTuple(rel.columns, change.old, parsers);
      const keyOnly = change.oldKind === 'K';
      event = {
        ...base,
        type: 'DELETE',
        new: null,
        old: keyOnly ? keyOf(rel.columns, o.row) ?? o.row : o.row,
        ...(keyOnly ? { oldKeyOnly: true as const } : {}),
      };
    }

    if (byteSize(event) > maxBytes) {
      const key = keyOf(rel.columns, event.new ?? event.old ?? {});
      event = {
        ...event,
        new: event.new ? key : null,
        old: event.type === 'INSERT' ? null : key,
        truncated: true,
      };
      delete event.partial;
    }
    events.push({ channel, event, key: keyOf(rel.columns, event.new ?? event.old ?? {}) });
  });

  return { events, skipped, truncated };
}
