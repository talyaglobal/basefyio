import { BadRequestException, Controller, Post, Body, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { AiService } from './ai.service';
import { AiSqlValidatorService } from './ai-sql-validator.service';

@Controller('ai')
@UseGuards(JwtAuthGuard)
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly validator: AiSqlValidatorService,
  ) {}

  @Post('chat')
  chat(
    @CurrentUser() user: JwtPayload,
    @Body()
    body: {
      message: string;
      history?: { role: 'user' | 'assistant'; content: string }[];
      context?: {
        projectId?: string;
        projectName?: string;
        tables?: string[];
        page?: string;
        allProjects?: { id: string; name: string }[];
        mode?: 'ask' | 'plan' | 'agent';
      };
    },
  ) {
    return this.aiService.chat(
      user.sub,
      body.message,
      body.history ?? [],
      body.context ?? {},
    );
  }

  /**
   * Check SQL the assistant proposed without running it. The project must be
   * one the caller's team owns (withProjectDb checks it); nothing persists.
   */
  @Post('validate-sql')
  validateSql(
    @CurrentUser() user: JwtPayload,
    @Body() body: { projectId?: string; sql?: string; precedingSql?: string },
  ) {
    if (!body?.projectId || typeof body.projectId !== 'string') {
      throw new BadRequestException('projectId is required');
    }
    if (typeof body.sql !== 'string') throw new BadRequestException('sql must be a string');
    const preceding = typeof body.precedingSql === 'string' ? body.precedingSql.slice(0, 20_000) : undefined;
    return this.validator.validate(body.projectId, user.sub, body.sql, preceding);
  }
}
