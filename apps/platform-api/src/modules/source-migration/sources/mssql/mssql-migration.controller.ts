import { Body, Controller, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { MssqlMigrationService } from './mssql-migration.service';
import { StartMssqlDto, ValidateMssqlDto } from './mssql-migration.dto';
import { MssqlEnabledGuard } from './mssql-enabled.guard';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Copy a Microsoft SQL Server database (SQL Server 2016 or newer, Azure SQL Database, Azure SQL Managed Instance)
 * into a new project's PostgreSQL database. Off unless MIGRATION_SOURCE_MSSQL is on: then both routes answer 404.
 * Status, events and cancel of a started job are the shared import-job routes
 * (`/projects/import-supabase/jobs/:jobId/...`): the job runs on the same queue.
 */
@Controller('projects/migrate')
// The switch first: while the source is off its routes answer 404 to everyone, signed in or not.
@UseGuards(MssqlEnabledGuard, JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class MssqlMigrationController {
  constructor(private readonly mssql: MssqlMigrationService) {}

  /** Connect, read the catalogue, and report what will and will not be migrated. Reads only. */
  @Scopes('projects:write')
  @Post('mssql/validate')
  async validate(@Body() body: ValidateMssqlDto, @CurrentUser() user: JwtPayload) {
    return this.mssql.validate(body, user.sub);
  }

  /** Create the project and queue the copy. */
  @Scopes('projects:write')
  @Post('mssql')
  async start(@Body() body: StartMssqlDto, @CurrentUser() user: JwtPayload) {
    return this.mssql.start(body, user.sub);
  }
}
