import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { AiUsageService } from './ai-usage.service';

@Controller('projects/:projectId/ai-usage')
@UseGuards(JwtAuthGuard)
export class AiUsageController {
  constructor(private readonly usage: AiUsageService) {}

  /** This month's platform-key AI usage and cap for the team that owns the project. */
  @Get()
  get(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.usage.summaryForProject(projectId, user.sub);
  }
}
