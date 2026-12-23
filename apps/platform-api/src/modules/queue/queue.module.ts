import { Module, Global } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { redisConnectionOptions } from '../../config/connection-urls';

export const IMPORT_QUEUE = 'import';
export const EMAIL_QUEUE = 'email';
export const EXPORT_QUEUE = 'export';
export const BILLING_QUEUE = 'billing';
/** Generic CSV/XLSX → table import (distinct from supabase-import, which is a
 *  whole-project Supabase migration). */
export const DATA_IMPORT_QUEUE = 'data-import';
/** Async pgvector embedding generation (semantic search, RAG, recommendations). */
export const EMBEDDING_QUEUE = 'embedding';
/** RAG document ingest/index jobs (chunk → embed → store). */
export const RAG_INDEX_QUEUE = 'rag-index';
/** Per-project vector store maintenance (re-embed after an embedding provider switch). */
export const TENANT_EMBEDDING_QUEUE = 'tenant-embedding';
/** Project automation flows (trigger → actions), executed asynchronously. */
export const FLOW_QUEUE = 'flow';
/** Data Engine platform vectors: embed one record after a write, re-embed an entity. */
export const DATA_VECTOR_QUEUE = 'data-vector';
/** Short source checks (validate, start check) the api hands to the migration worker (source-migration/job/remote-probe.ts). */
export const MIGRATION_PROBE_QUEUE = 'migration-probe';
/** "Download my data": one ZIP of a platform user's own account data (account-export module). */
export const ACCOUNT_EXPORT_QUEUE = 'account-export';

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      useFactory: (config: ConfigService) => {
        // Queue state must not be evicted, so BullMQ uses the durable instance
        // (the cache instance when no separate one is configured).
        const redisUrl =
          config.get<string>('redis.queueUrl') ||
          config.get<string>('redis.url') ||
          'redis://localhost:6379';
        return {
          connection: {
            ...redisConnectionOptions(redisUrl),
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
            enableOfflineQueue: true,
          },
        };
      },
      inject: [ConfigService],
    }),
    BullModule.registerQueue(
      { name: IMPORT_QUEUE },
      { name: EMAIL_QUEUE },
      { name: EXPORT_QUEUE },
      { name: BILLING_QUEUE },
      { name: DATA_IMPORT_QUEUE },
      { name: EMBEDDING_QUEUE },
      { name: RAG_INDEX_QUEUE },
      { name: TENANT_EMBEDDING_QUEUE },
      { name: FLOW_QUEUE },
      { name: DATA_VECTOR_QUEUE },
      { name: MIGRATION_PROBE_QUEUE },
      { name: ACCOUNT_EXPORT_QUEUE },
    ),
  ],
  exports: [BullModule],
})
export class QueueModule {}
