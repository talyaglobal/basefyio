import { Body, Controller, Get, Optional, Post, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { JwtOrPlatformTokenGuard } from '../../../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../../../api-tokens/scopes.guard';
import { Scopes } from '../../../api-tokens/scopes.decorator';
import { CurrentUser, type JwtPayload } from '../../../../common/decorators/current-user.decorator';
import { FirestoreMigrationService } from './firestore-migration.service';
import { StartFirestoreDto, ValidateFirestoreDto } from './firestore-migration.dto';
import { FirestoreEnabledGuard } from './firestore-enabled.guard';
import { PostgresMigrationService } from '../postgres/postgres-migration.service';
import { MongoMigrationService } from '../mongodb/mongodb-migration.service';
import { MysqlMigrationService } from '../mysql/mysql-migration.service';
import { CouchbaseMigrationService } from '../couchbase/couchbase-migration.service';
import { MssqlMigrationService } from '../mssql/mssql-migration.service';
import { PocketbaseMigrationService } from '../pocketbase/pocketbase-migration.service';
import { AppwriteMigrationService } from '../appwrite/appwrite-migration.service';
import { TextCodesInterceptor } from '../../../../common/text-codes/text-codes.interceptor';

/**
 * Migration sources beyond the Supabase import (plan: migration-sources, section 1). Guards and scopes are those of
 * the Supabase import routes. Status, events and cancel of a started job are the shared import-job routes
 * (`/projects/import-supabase/jobs/:jobId/...`): the job runs on the same queue and processor.
 */
@Controller('projects/migrate')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
@UseInterceptors(TextCodesInterceptor)
export class FirestoreMigrationController {
  constructor(
    private readonly firestore: FirestoreMigrationService,
    @Optional() private readonly postgres?: PostgresMigrationService,
    @Optional() private readonly mongodb?: MongoMigrationService,
    @Optional() private readonly mysql?: MysqlMigrationService,
    @Optional() private readonly couchbase?: CouchbaseMigrationService,
    @Optional() private readonly mssql?: MssqlMigrationService,
    @Optional() private readonly pocketbase?: PocketbaseMigrationService,
    @Optional() private readonly appwrite?: AppwriteMigrationService,
  ) {}

  /** Which optional sources the dashboard may show. A source that is off is not listed as available at all. */
  @Scopes('projects:read')
  @Get('sources')
  async sources(@CurrentUser() user: JwtPayload, @Query('teamId') teamId?: string) {
    const team = typeof teamId === 'string' && teamId ? teamId : undefined;
    // Membership is checked by the first call; the second only reads its switch.
    const listed = await this.firestore.sources(user.sub, team);
    const postgres = this.postgres ? await this.postgres.enabled(team ?? '', user.sub) : false;
    // Listed only while on, so the answer is unchanged while the MongoDB switch is off.
    const mongodb = this.mongodb ? await this.mongodb.enabled(team ?? '', user.sub) : false;
    const mysql = this.mysql ? await this.mysql.enabled(team ?? '', user.sub) : false;
    const couchbase = this.couchbase ? await this.couchbase.enabled(team ?? '', user.sub) : false;
    const mssql = this.mssql ? await this.mssql.enabled(team ?? '', user.sub) : false;
    const pocketbase = this.pocketbase ? await this.pocketbase.enabled(team ?? '', user.sub) : false;
    const appwrite = this.appwrite ? await this.appwrite.enabled(team ?? '', user.sub) : false;
    return {
      ...listed,
      postgres,
      ...(mongodb ? { mongodb: true as const } : {}),
      ...(mysql ? { mysql: true as const } : {}),
      ...(couchbase ? { couchbase: true as const } : {}),
      ...(mssql ? { mssql: true as const } : {}),
      ...(pocketbase ? { pocketbase: true as const } : {}),
      ...(appwrite ? { appwrite: true as const } : {}),
    };
  }

  /** Check a service-account key, list the collections and return the proposal to approve. */
  @Scopes('projects:write')
  @UseGuards(FirestoreEnabledGuard)
  @Post('firestore/validate')
  async validate(@Body() body: ValidateFirestoreDto, @CurrentUser() user: JwtPayload) {
    return this.firestore.validate(body, user.sub);
  }

  /** Start the copy of an approved proposal into a new project (or an existing one for a re-run). */
  @Scopes('projects:write')
  @UseGuards(FirestoreEnabledGuard)
  @Post('firestore')
  async start(@Body() body: StartFirestoreDto, @CurrentUser() user: JwtPayload) {
    return this.firestore.start(body, user.sub);
  }
}
