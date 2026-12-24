import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { Request } from 'express';
import { SqlService } from './sql.service';
import { wantsExactValues } from '../../common/pg/exact-values';
import { ExecuteSqlDto } from './dto/execute-sql.dto';
import { CancelSqlDto, CreateSavedQueryDto, UpdateSavedQueryDto } from './dto/sql-workbench.dto';
import { SqlWorkbenchService } from './sql-workbench.service';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import { ApiKeyPayload } from '../../common/guards/api-key.guard';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { PlanGate } from '../../common/decorators/plan-gate.decorator';
import { coded } from '../../common/errors/coded';

@Controller('sql')
@UseGuards(JwtOrApiKeyGuard)
export class SqlController {
  constructor(
    private readonly sqlService: SqlService,
    private readonly workbench: SqlWorkbenchService,
  ) {}

  /**
   * History, saved queries and cancel belong to the dashboard's SQL editor (#41):
   * a signed-in team member, never an API key.
   */
  private dashboardUser(req: Request & { apiKeyPayload?: ApiKeyPayload }, user?: JwtPayload): string {
    if (req.apiKeyPayload || !user?.sub) {
      throw new ForbiddenException(coded('SQL_EDITOR_ONLY', 'This is part of the dashboard SQL editor; sign in to use it.'));
    }
    return user.sub;
  }

  @PlanGate('sql')
  @Post('execute')
  async execute(
    @Body() dto: ExecuteSqlDto,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    // An API-key call must run under the key's database role so RLS applies;
    // the public anon key can then read what policy allows and write nothing.
    // A dashboard team member (JWT, no apiKeyPayload) keeps owner access — the
    // SQL editor — by leaving rls undefined.
    const key = req.apiKeyPayload;
    const rls = key
      ? { role: key.dbRole, jwtClaims: key.jwtClaims }
      : undefined;

    return this.sqlService.execute(dto.projectId, dto.query, user?.sub, {
      page: dto.page,
      limit: dto.limit,
      countTotal: dto.countTotal,
      params: dto.params,
      rls,
      readOnly: dto.readOnly === true,
      separateStatements: dto.separateStatements === true,
      runId: key ? undefined : dto.runId,
      exactValues: !key && wantsExactValues(req.headers),
    });
  }

  /** Stop a run the editor started with this runId (#41). */
  @Post('cancel')
  cancel(
    @Body() dto: CancelSqlDto,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.sqlService.cancelRun(dto.projectId, dto.runId, this.dashboardUser(req, user));
  }

  /** The caller's own last runs on the project, newest first (#41). */
  @Get('history')
  history(
    @Query('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.workbench.history(projectId, this.dashboardUser(req, user));
  }

  /** Saved queries, shared with the project's team (#41). */
  @Get('saved')
  listSaved(
    @Query('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.workbench.listSaved(projectId, this.dashboardUser(req, user));
  }

  @Post('saved')
  createSaved(
    @Body() dto: CreateSavedQueryDto,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.workbench.createSaved(dto.projectId, this.dashboardUser(req, user), dto.name, dto.query);
  }

  @Patch('saved/:id')
  updateSaved(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSavedQueryDto,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.workbench.updateSaved(dto.projectId, this.dashboardUser(req, user), id, dto.name, dto.query);
  }

  @Delete('saved/:id')
  deleteSaved(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('projectId', ParseUUIDPipe) projectId: string,
    @Req() req: Request & { apiKeyPayload?: ApiKeyPayload },
    @CurrentUser() user?: JwtPayload,
  ) {
    return this.workbench.deleteSaved(projectId, this.dashboardUser(req, user), id);
  }
}
