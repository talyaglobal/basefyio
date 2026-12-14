import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { IntegrationsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { GitHubService } from './github.service';
import { VercelService } from './vercel.service';
import { BuildfyioService } from './buildfyio.service';
import { BuildfyioTeamTokenService } from './buildfyio-team-token.service';
import { ProjectActivityModule } from '../projects/project-activity.module';
import { SqlModule } from '../sql/sql.module';
import { RepoMigrationsService } from './repo-migrations.service';

@Module({
  imports: [HttpModule, ProjectActivityModule, SqlModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, GitHubService, VercelService, BuildfyioService, BuildfyioTeamTokenService, RepoMigrationsService],
})
export class IntegrationsModule {}
