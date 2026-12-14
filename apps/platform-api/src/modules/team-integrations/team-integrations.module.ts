import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TeamIntegrationsController } from './team-integrations.controller';
import { TeamIntegrationsService } from './team-integrations.service';
import { TeamsModule } from '../teams/teams.module';
import { BuildfyioService } from '../integrations/buildfyio.service';
import { BuildfyioTeamTokenService } from '../integrations/buildfyio-team-token.service';

@Module({
  imports: [HttpModule, TeamsModule],
  controllers: [TeamIntegrationsController],
  providers: [TeamIntegrationsService, BuildfyioService, BuildfyioTeamTokenService],
  exports: [TeamIntegrationsService],
})
export class TeamIntegrationsModule {}
