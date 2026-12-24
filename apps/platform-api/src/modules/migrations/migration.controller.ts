import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { withPlanCodes } from '../../common/text-codes/screen-text-codes';
import { MigrationService } from './migration.service';

@Controller()
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class MigrationController {
  constructor(private readonly migrations: MigrationService) {}

  @Scopes('blueprints:write')
  @Post('blueprints/:id/migrations/plan')
  async plan(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return withPlanCodes(await this.migrations.plan(id, user?.sub));
  }

  @Scopes('blueprints:read')
  @Get('blueprints/:id/migrations')
  async list(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return (await this.migrations.list(id, user?.sub)).map(withPlanCodes);
  }

  @Scopes('blueprints:read')
  @Get('migrations/:runId')
  async get(@Param('runId') runId: string, @CurrentUser() user: JwtPayload) {
    return withPlanCodes(await this.migrations.get(runId, user?.sub));
  }

  @Scopes('blueprints:write')
  @Post('migrations/:runId/apply')
  async apply(
    @Param('runId') runId: string,
    @Body() body: { force?: boolean },
    @CurrentUser() user: JwtPayload,
  ) {
    return withPlanCodes(await this.migrations.apply(runId, !!body?.force, user?.sub));
  }
}
