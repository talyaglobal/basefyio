import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BatchedInsertBuffer, BatchedInsertBufferStats } from './batched-insert-buffer';
import { DB_LOAD_CONFIG, DbLoadConfig, readDbLoadConfig } from './db-load.config';

/** One `audit_logs` row, with its id and timestamp set by the caller. */
export type AuditLogRow = Prisma.AuditLogCreateManyInput & { id: string; createdAt: Date };

/**
 * Writes the HTTP access audit rows (`audit_logs`) in batches.
 *
 * Before this, every authenticated request cost one INSERT on the platform
 * database — 11.3 million calls and about 33,000 s of database time by
 * 2026-12-07, the largest single cost there. Rows now wait in a bounded buffer
 * per replica and go out as one multi-row INSERT every second (or every
 * AUDIT_LOG_BATCH_MAX_ROWS rows), through the shared Prisma pool.
 *
 * The rows are the same rows: the caller sets `id` (a UUID, as the column's
 * default would) and `createdAt` (the moment the request finished, which the
 * default would have stamped a few milliseconds later), so nothing about a
 * stored row changes except that it appears up to a second later.
 *
 * AUDIT_LOG_BATCH=off turns it off; the interceptor then inserts each row
 * directly, as before.
 */
@Injectable()
export class AuditLogWriterService implements OnModuleDestroy, OnApplicationShutdown {
  private readonly logger = new Logger('AuditLogWriter');
  private readonly buffer: BatchedInsertBuffer<AuditLogRow> | null;
  readonly enabled: boolean;

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() @Inject(DB_LOAD_CONFIG) config?: DbLoadConfig,
  ) {
    const cfg = (config ?? readDbLoadConfig()).auditBatch;
    this.enabled = cfg.enabled && !!prisma;
    this.buffer = this.enabled
      ? new BatchedInsertBuffer<AuditLogRow>({
          name: 'audit_logs',
          maxRows: cfg.maxRows,
          flushIntervalMs: cfg.flushMs,
          maxBuffered: cfg.maxBuffered,
          insertMany: (rows) => this.prisma!.auditLog.createMany({ data: rows }),
          insertOne: (row) => this.prisma!.auditLog.create({ data: row, select: { id: true } }),
          logger: this.logger,
        }).start()
      : null;
    if (this.enabled) {
      this.logger.log(
        `audit_logs batching on: up to ${cfg.maxRows} rows per insert, every ${cfg.flushMs} ms, at most ${cfg.maxBuffered} buffered`,
      );
    }
  }

  /** Queues one row. Never throws, never awaits. */
  add(row: AuditLogRow): void {
    this.buffer?.add(row);
  }

  flush(): Promise<void> {
    return this.buffer?.flush() ?? Promise.resolve();
  }

  stats(): BatchedInsertBufferStats | null {
    return this.buffer?.stats() ?? null;
  }

  /**
   * Graceful shutdown (SIGTERM, `enableShutdownHooks` in main.ts): the buffer
   * is drained in the first shutdown hook Nest calls. If PrismaService happens
   * to disconnect first, Prisma connects again for the drain's query (it
   * reconnects lazily after `$disconnect`). Rows that arrive after this are
   * inserted directly.
   */
  async onModuleDestroy(): Promise<void> {
    await this.drainForShutdown(5_000);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.drainForShutdown(1_000);
  }

  private async drainForShutdown(timeoutMs: number): Promise<void> {
    if (!this.buffer) return;
    const hadRows = this.buffer.size;
    const left = await this.buffer.close(timeoutMs);
    if (hadRows > 0 && left === 0) this.logger.log(`audit_logs buffer drained (${hadRows} row(s))`);
  }
}
