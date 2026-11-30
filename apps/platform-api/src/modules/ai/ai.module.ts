import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { RagService } from './rag.service';
import { AiSchemaService } from './ai-schema.service';
import { AiSqlValidatorService } from './ai-sql-validator.service';

@Module({
  // ProjectsModule exports ProjectDatabaseService, the checked read path into a
  // project database that the schema reader and the SQL check go through.
  imports: [ProjectsModule],
  controllers: [AiController],
  // EmbeddingModule is @Global() so EmbeddingService and VectorStoreService
  // are available without an explicit import here.
  providers: [AiService, RagService, AiSchemaService, AiSqlValidatorService],
})
export class AiModule {}
