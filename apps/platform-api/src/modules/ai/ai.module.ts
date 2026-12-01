import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { FeaturesModule } from '../features/features.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { RagService } from './rag.service';
import { AiSchemaService } from './ai-schema.service';
import { AiSqlValidatorService } from './ai-sql-validator.service';
import { ProjectAiConfigService } from './project-ai-config.service';
import { ProjectAiConfigController } from './project-ai-config.controller';

@Module({
  // ProjectsModule exports ProjectDatabaseService, the checked read path into a
  // project database that the schema reader and the SQL check go through.
  // FeaturesModule: the ai_panel_v2 flag gates POST /ai/chat/stream.
  imports: [ProjectsModule, FeaturesModule],
  controllers: [AiController, ProjectAiConfigController],
  // EmbeddingModule is @Global() so EmbeddingService and VectorStoreService
  // are available without an explicit import here.
  providers: [AiService, RagService, AiSchemaService, AiSqlValidatorService, ProjectAiConfigService],
})
export class AiModule {}
