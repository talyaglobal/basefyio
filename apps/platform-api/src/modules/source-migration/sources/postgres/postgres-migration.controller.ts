import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { PostgresMigrationService } from './postgres-migration.service';
import { StartPostgresDto, ValidatePostgresDto } from './postgres-migration.dto';
import { PostgresEnabledGuard } from './postgres-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy a PostgreSQL database into a new project (plan: migration-sources, section 2(a)). Off unless
 * MIGRATION_SOURCE_POSTGRES is on: then both routes answer 404. Status, events and cancel of a started job are the
 * shared import-job routes (`/projects/import-supabase/jobs/:jobId/...`): the job runs on the same queue.
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(PostgresEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class PostgresMigrationController {
  constructor(private readonly postgres: PostgresMigrationService) {}

  /** Connect, read the catalogue, and report what will and will not be migrated. Reads only. */
  @Scopes('projects:write')
  @Post('postgres/validate')
  async validate(@Body() body: ValidatePostgresDto, @CurrentUser() user: JwtPayload) {
    return this.postgres.validate(body, user.sub);
  }

  /** Create the project and queue the copy. */
  @Scopes('projects:write')
  @Post('postgres')
  async start(@Body() body: StartPostgresDto, @CurrentUser() user: JwtPayload) {
    return this.postgres.start(body, user.sub);
  }
}
