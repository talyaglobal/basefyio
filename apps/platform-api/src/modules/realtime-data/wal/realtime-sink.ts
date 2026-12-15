import type { RealtimeFanoutService } from '../realtime-fanout.service';
import type { RealtimeKind, SystemFrame } from '../realtime-data.types';
import type { ChangeSink, CommittedTransaction } from './change-sink';
import type { TypeParsers } from './pg-value-codec';
import { mapTransaction } from './wal-event-mapper';
import { WAL_LIMITS } from './wal.constants';

/**
 * Realtime sink (plan 2.1): bound entities only, published through the existing fan-out, so the replay
 * buffer, Redis `rt:<projectId>`, row filters and `RealtimePolicyService.filterByPolicy` run exactly as for
 * an API write. Nothing here decides who may read a row.
 */
export interface RealtimeSinkDeps {
  fanout: Pick<RealtimeFanoutService, 'publish'>;
  /** Whether `kind:entity` has realtime switched on (RealtimeDataService.isEnabled, cached 30 s). */
  isEnabled: (projectId: string, kind: RealtimeKind, entity: string) => Promise<boolean>;
  /** The project's REST type parsers, so a decoded row equals an API row. */
  parsers: () => TypeParsers;
  /** Fill columns the log did not carry, by key. Optional; without it the event says `partial`. */
  fillUnchanged?: (projectId: string, kind: RealtimeKind, entity: string, key: Record<string, unknown>, columns: string[]) => Promise<Record<string, unknown> | null>;
  now?: () => number;
  eventsPerSecond?: number;
  burst?: number;
}

/** Most `partial` rows read back per transaction; the rest stay marked partial. */
const MAX_FILLS_PER_TX = 100;

export class RealtimeSink implements ChangeSink {
  readonly name = 'realtime';
  private tokens: number;
  private lastRefill: number;
  private skippedSinceWarn = 0;
  private lastWarnAt = 0;

  constructor(private readonly deps: RealtimeSinkDeps) {
    this.tokens = deps.burst ?? WAL_LIMITS.burst;
    this.lastRefill = (deps.now ?? Date.now)();
  }

  private take(): boolean {
    const now = (this.deps.now ?? Date.now)();
    const rate = this.deps.eventsPerSecond ?? WAL_LIMITS.eventsPerSecond;
    const cap = (this.deps.burst ?? WAL_LIMITS.burst) + rate;
    this.tokens = Math.min(cap, this.tokens + ((now - this.lastRefill) / 1000) * rate);
    this.lastRefill = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  async handle(tx: CommittedTransaction): Promise<void> {
    // Which entities are bound: one lookup per entity per transaction (cached in the service).
    const bound = new Map<string, boolean>();
    for (const c of tx.changes) {
      const rels = c.op === 'truncate' ? c.relations : [c.relation];
      for (const r of rels) {
        const kind: RealtimeKind | null = r.schema === 'public' ? 'table' : r.schema === 'nosql' ? 'collection' : null;
        if (!kind) continue;
        const key = `${kind}:${r.name}`;
        if (!bound.has(key)) bound.set(key, await this.deps.isEnabled(tx.projectId, kind, r.name).catch(() => false));
      }
    }
    if (![...bound.values()].some(Boolean)) return;

    const { events, skipped, truncated } = mapTransaction(tx, {
      parsers: this.deps.parsers(),
      wanted: (kind, entity) => bound.get(`${kind}:${entity}`) === true,
    });

    let fills = 0;
    let rateSkipped = 0;
    for (const { channel, event, key } of events) {
      if (!this.take()) {
        rateSkipped++;
        continue;
      }
      if (event.partial?.length && this.deps.fillUnchanged && fills < MAX_FILLS_PER_TX) {
        if (key) {
          fills++;
          const filled = await this.deps
            .fillUnchanged(tx.projectId, event.kind, event.entity, key, event.partial)
            .catch(() => null);
          if (filled && event.new) {
            for (const c of event.partial) if (c in filled) event.new[c] = filled[c];
            const rest = event.partial.filter((c) => !(c in filled));
            if (rest.length) event.partial = rest;
            else delete event.partial;
          }
        }
      }
      this.deps.fanout.publish({ kind: 'data_change', projectId: tx.projectId, channel, event });
    }

    for (const [channel, n] of Object.entries(skipped)) this.warn(tx.projectId, channel, n, 'transaction_limit');
    if (rateSkipped) this.warnRate(tx.projectId, rateSkipped);
    for (const channel of truncated) {
      this.system(tx.projectId, channel, {
        code: 'table_truncated',
        message: `${channel.split(':')[1]} was emptied with TRUNCATE. Reload the data you show.`,
      });
    }
  }

  gap(projectId: string, reason: string): void {
    this.system(projectId, '*', {
      code: 'stream_gap',
      reason,
      message: 'Changes made while the database stream was starting may not have been sent. Reload the data you show.',
    });
  }

  private warn(projectId: string, channel: string, n: number, reason: string): void {
    this.system(projectId, channel, {
      code: 'changes_skipped',
      reason,
      count: n,
      message: `${n} changes to ${channel.split(':')[1]} in one transaction were not sent (limit ${WAL_LIMITS.changesPerTxPerEntity}). Reload the data you show.`,
    });
  }

  /** Rate cuts are announced at most once a second, with the count since the last announcement. */
  private warnRate(projectId: string, n: number): void {
    this.skippedSinceWarn += n;
    const now = (this.deps.now ?? Date.now)();
    if (now - this.lastWarnAt < 1000) return;
    this.lastWarnAt = now;
    const count = this.skippedSinceWarn;
    this.skippedSinceWarn = 0;
    this.system(projectId, '*', {
      code: 'changes_skipped',
      reason: 'rate_limit',
      count,
      message: `${count} changes were not sent because the project wrote faster than ${this.deps.eventsPerSecond ?? WAL_LIMITS.eventsPerSecond} changes per second. Reload the data you show.`,
    });
  }

  private system(projectId: string, channel: string, data: SystemFrame['data']): void {
    const event: SystemFrame = { frame: 'warning', data };
    this.deps.fanout.publish({ kind: 'system', projectId, channel, event });
  }
}
