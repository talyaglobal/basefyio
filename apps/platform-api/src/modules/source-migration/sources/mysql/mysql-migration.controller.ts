import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { MysqlMigrationService } from './mysql-migration.service';
import { StartMysqlDto, ValidateMysqlDto } from './mysql-migration.dto';
import { MysqlEnabledGuard } from './mysql-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy a MySQL database (MySQL, MariaDB, PlanetScale and other MySQL-compatible servers) into a new project's
 * PostgreSQL database (plan: migration-sources, section 2(c)). Off unless MIGRATION_SOURCE_MYSQL is on: then both
 * routes answer 404. Status, events and cancel of a started job are the shared import-job routes
 * (`/projects/import-supabase/jobs/:jobId/...`): the job runs on the same queue.
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(MysqlEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class MysqlMigrationController {
  constructor(private readonly mysql: MysqlMigrationService) {}

  /** Connect, read the catalogue, and report what will and will not be migrated. Reads only. */
  @Scopes('projects:write')
  @Post('mysql/validate')
  async validate(@Body() body: ValidateMysqlDto, @CurrentUser() user: JwtPayload) {
    return this.mysql.validate(body, user.sub);
  }

  /** Create the project and queue the copy. */
  @Scopes('projects:write')
  @Post('mysql')
  async start(@Body() body: StartMysqlDto, @CurrentUser() user: JwtPayload) {
    return this.mysql.start(body, user.sub);
  }
}
