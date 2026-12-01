import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { ProjectAiConfigService } from './project-ai-config.service';

@Controller('projects/:projectId/ai-config')
@UseGuards(JwtAuthGuard)
export class ProjectAiConfigController {
  constructor(private readonly config: ProjectAiConfigService) {}

  @Get()
  get(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.config.get(projectId, user.sub);
  }

  @Put()
  set(
    @Param('projectId') projectId: string,
    @Body() body: { provider?: unknown; apiKey?: unknown; model?: unknown },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.config.set(projectId, user.sub, body ?? {});
  }

  @Post('test')
  test(
    @Param('projectId') projectId: string,
    @Body() body: { provider?: unknown; apiKey?: unknown; model?: unknown },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.config.test(projectId, user.sub, body ?? {});
  }

  @Delete()
  remove(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.config.remove(projectId, user.sub);
  }
}
