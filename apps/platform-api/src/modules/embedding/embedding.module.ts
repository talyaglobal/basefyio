import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { EMBEDDING_QUEUE } from '../queue/queue.module';
import { EmbeddingService } from './embedding.service';
import { VectorStoreService } from './vector-store.service';
import { EmbeddingProcessor } from './embedding.processor';
import { SchemaIndexerService } from './schema-indexer.service';
import { EmbeddingProviderService } from './providers/embedding-provider.service';
import { EmbeddingBudgetService } from './embedding-budget.service';
import { ProjectEmbeddingService } from './project-embedding.service';
import { AiUsageService } from '../ai/ai-usage.service';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: EMBEDDING_QUEUE })],
  providers: [
    EmbeddingProviderService,
    EmbeddingService,
    VectorStoreService,
    EmbeddingProcessor,
    SchemaIndexerService,
    EmbeddingBudgetService,
    ProjectEmbeddingService,
    // Metering and caps of platform-key AI (chat and embeddings); global so AiModule shares this instance.
    AiUsageService,
  ],
  exports: [
    EmbeddingProviderService,
    EmbeddingService,
    VectorStoreService,
    SchemaIndexerService,
    EmbeddingBudgetService,
    ProjectEmbeddingService,
    AiUsageService,
  ],
})
export class EmbeddingModule {}
