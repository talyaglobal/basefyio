import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  Param,
  Query,
  Body,
  Req,
  Headers,
  UseGuards,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import type { Request } from 'express';
import { EXACT_VALUES_HEADER, wantsExactValues } from '../../common/pg/exact-values';
import { ProjectDataService } from './project-data.service';
import { ProjectsService } from './projects.service';
import { ProjectSecretsService } from './project-secrets.service';
import { PrismaService } from '../../prisma/prisma.service';
import { PgBouncerService } from '../pgbouncer/pgbouncer.service';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { ServiceKeyOnly } from '../../common/decorators/api-key-scope.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from './project-activity.service';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';

/**
 * Tables, rows and connection strings.
  *
  * Every route here runs on a pool connected as the project's database OWNER,
  * with no SET LOCAL ROLE, so RLS does not apply to any of it: DDL, arbitrary
  * row reads and writes, DROP TABLE. GET connect goes further and returns the
  * database password and the project's own service key.
  *
  * None of that may be reachable with the anon key, which ships inside every
  * customer's browser bundle — it was a one-request path from the public key to
  * owner credentials, which made every other control here moot.
  *
  * The dashboard and the CLI both call these with a dashboard JWT and are
  * unaffected. Browser data access belongs on /rest/v1, which is role-switched
  * and policy-governed.
 */
@Controller('projects/:projectId')
@UseGuards(JwtOrApiKeyGuard)
@ServiceKeyOnly()
export class ProjectDataController {
  constructor(
    private readonly dataService: ProjectDataService,
    private readonly projectsService: ProjectsService,
    private readonly activity: ProjectActivityService,
    private readonly prisma: PrismaService,
    private readonly pgbouncer: PgBouncerService,
    private readonly secrets: ProjectSecretsService,
  ) {}

  @Get('tables')
  async listTables(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.dataService.listTables(projectId, user?.sub);
  }

  @Get('tables/:tableName/columns')
  async getColumns(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Query('schema') schema?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.dataService.getColumns(projectId, user?.sub, tableName, schema);
  }

  @Get('tables/:tableName/rows')
  async getRows(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('schema') schema?: string,
    @Query('search') search?: string,
    @Query('orderBy') orderBy?: string,
    @Query('orderDir') orderDir?: 'asc' | 'desc',
    @Headers(EXACT_VALUES_HEADER) values?: string,
  ) {
    return this.dataService.getRows(
      projectId,
      user?.sub,
      tableName,
      page,
      limit,
      schema,
      search,
      orderBy,
      orderDir === 'desc' ? 'desc' : orderDir === 'asc' ? 'asc' : undefined,
      !!user?.sub && wantsExactValues({ [EXACT_VALUES_HEADER]: values }),
    );
  }

  @PlanGate('db_write')
  @Post('tables')
  async createTable(
    @Param('projectId') projectId: string,
    @Body() body: {
      name: string;
      columns: { name: string; type: string; nullable: boolean; isPrimary: boolean; isUnique?: boolean; defaultValue?: string }[];
    },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.createTable(projectId, user?.sub, body.name, body.columns);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_CREATED,
      title: `Table created: ${body.name}`,
      detail: `${body.columns.length} columns`,
    });
    return result;
  }

  @PlanGate('db_write')
  @Post('tables/:tableName/rows')
  async insertRow(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: Record<string, unknown>,
    @Query('schema') schema?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const row = await this.dataService.insertRow(projectId, user?.sub, tableName, body, schema);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_ROW_INSERTED,
      title: `Row inserted: ${tableName}`,
      detail: `${Object.keys(body).length} field(s)`,
    });
    return row;
  }

  @PlanGate('db_write')
  @Put('tables/:tableName/rows')
  async updateRow(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: { pkWhere: Record<string, unknown>; data: Record<string, unknown>; expected?: Record<string, unknown> },
    @Query('schema') schema?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const row = await this.dataService.updateRow(projectId, user?.sub, tableName, body.pkWhere, body.data, schema, body.expected);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_ROW_UPDATED,
      title: `Row updated: ${tableName}`,
      detail: `PK: ${JSON.stringify(body.pkWhere)} | Changed: ${Object.keys(body.data || {}).length} field(s)`,
    });
    return row;
  }

  @Delete('tables/:tableName/rows')
  async deleteRow(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: { pkWhere: Record<string, unknown> },
    @Query('schema') schema?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.deleteRow(projectId, user?.sub, tableName, body.pkWhere, schema);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_ROW_DELETED,
      title: `Row deleted: ${tableName}`,
      detail: `PK: ${JSON.stringify(body.pkWhere)}`,
    });
    return result;
  }

  @Post('tables/:tableName/deduplicate-rows')
  async deduplicateRows(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: { keyColumns: string[]; preview?: boolean },
    @Query('schema') schema?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const keyColumns = body?.keyColumns;
    const preview = Boolean(body?.preview);
    const result = await this.dataService.deduplicateTableRows(
      projectId,
      user?.sub,
      tableName,
      keyColumns,
      schema,
      preview,
    );
    if (!preview && (result.deleted ?? 0) > 0) {
      await this.activity.append(projectId, {
        userId: user?.sub,
        kind: ProjectActivityKind.TABLE_ROWS_DEDUPLICATED,
        title: `Duplicates removed: ${tableName}`,
        detail: `${result.deleted} row(s) deleted · keys: ${keyColumns.join(', ')}${result.partial ? ' · more may remain (run again)' : ''}`,
      });
    }
    return result;
  }

  @Delete('tables/:tableName')
  async dropTable(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.dropTable(projectId, user?.sub, tableName);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_DROPPED,
      title: `Table dropped: ${tableName}`,
    });
    return result;
  }

  @Patch('tables/:tableName')
  async renameTable(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: { name: string },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.renameTable(projectId, user?.sub, tableName, body?.name ?? '');
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_RENAMED,
      title: `Table renamed: ${tableName} -> ${body?.name}`,
    });
    return result;
  }

  @PlanGate('db_write')
  @Post('tables/:tableName/columns')
  async addColumn(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: { name: string; type: string; nullable: boolean; defaultValue?: string; isUnique?: boolean },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.addColumn(projectId, user?.sub, tableName, body);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_COLUMN_ADDED,
      title: `Column added: ${tableName}.${body.name}`,
    });
    return result;
  }

  @Put('tables/:tableName/columns/:columnName')
  async editColumn(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Param('columnName') columnName: string,
    @Body() body: { name?: string; type?: string; nullable?: boolean; defaultValue?: string | null; isUnique?: boolean },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.editColumn(projectId, user?.sub, tableName, columnName, body);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_COLUMN_UPDATED,
      title: `Column updated: ${tableName}.${columnName}`,
      detail: Object.keys(body).join(', '),
    });
    return result;
  }

  @Delete('tables/:tableName/columns/:columnName')
  async deleteColumn(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Param('columnName') columnName: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.deleteColumn(projectId, user?.sub, tableName, columnName);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_COLUMN_DELETED,
      title: `Column deleted: ${tableName}.${columnName}`,
    });
    return result;
  }

  @Get('tables/:tableName/foreign-keys')
  async getForeignKeys(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Query('schema') schema?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.dataService.getForeignKeys(projectId, user?.sub, tableName, schema);
  }

  @Post('tables/:tableName/foreign-keys')
  async addForeignKey(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Body() body: { columnName: string; foreignTableName: string; foreignColumnName: string },
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.addForeignKey(projectId, user?.sub, tableName, body);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_FK_ADDED,
      title: `Foreign key added: ${tableName}.${body.columnName}`,
      detail: `-> ${body.foreignTableName}.${body.foreignColumnName}`,
    });
    return result;
  }

  @Delete('tables/:tableName/foreign-keys/:constraintName')
  async deleteForeignKey(
    @Param('projectId') projectId: string,
    @Param('tableName') tableName: string,
    @Param('constraintName') constraintName: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.dataService.deleteForeignKey(projectId, user?.sub, tableName, constraintName);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.TABLE_FK_DELETED,
      title: `Foreign key removed: ${tableName}`,
      detail: constraintName,
    });
    return result;
  }

  @Get('connect')
  async getConnectionStrings(
    @Param('projectId') projectId: string,
    @Req() req: Request & { apiKeyPayload?: { projectId: string; role: string } },
    @CurrentUser() user?: JwtPayload,
  ) {
    const api = req.apiKeyPayload;
    const allowRepairWithServiceKey =
      Boolean(!user?.sub && api?.role === 'service' && api.projectId === projectId);

    if (user?.sub || allowRepairWithServiceKey) {
      await this.projectsService.ensureProjectMigrationGrants(projectId, user?.sub, {
        skipTeamAssert: allowRepairWithServiceKey,
      });
    }

    // findOne checks team membership and never carries credentials; the connection row is
    // loaded separately and only ever leaves masked (#14). The values come from
    // POST /projects/:id/secrets/reveal.
    const project = await this.projectsService.findOne(projectId, user?.sub);
    const row = await this.secrets.loadConnectionRow(projectId);
    const connStrings = this.secrets.masked(row);

    // Include permission info for the current user
    let canResetDbPassword = false;
    let canRevealSecrets = false;
    if (user?.sub && project.teamId) {
      try {
        const role = await this.secrets.memberRole(project.teamId, user.sub);
        if (role === 'OWNER') {
          canResetDbPassword = true;
        } else if (role) {
          const perms = await this.prisma.teamRolePermission.findUnique({
            where: { teamId_role: { teamId: project.teamId, role } },
          });
          canResetDbPassword = perms?.canResetDbPassword ?? false;
        }
        canRevealSecrets = role ? await this.secrets.roleMayReveal(project.teamId, role) : false;
      } catch {
        // Permission check failed — default to false
      }
    }

    // Pooler cap for this database and where it comes from (project, plan,
    // platform default or none), so the Connection page can show and set it.
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId: project.teamId },
      select: { plan: { select: { maxDbConnections: true } } },
    });
    const planMax = sub?.plan?.maxDbConnections ?? null;
    const pooler = {
      ...this.pgbouncer.describeDbConnectionLimit({
        maxDbConnections: project.maxDbConnections ?? null,
        planMaxDbConnections: planMax,
      }),
      planCeiling: this.pgbouncer.planCeiling(planMax),
    };

    return { ...connStrings, canResetDbPassword, canRevealSecrets, pooler };
  }
}
