import {
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Query,
  Req,
  UseGuards,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ManagementPermissionGuard } from '../../common/guards/management-permission.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { RequireManagementPermission } from '../../common/decorators/management-permission.decorator';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { RequestWithTraceId } from '../../common/middleware/trace-id.middleware';
import { AuditSinkService } from '../../common/audit/audit-sink.service';
import { toAuditEvent } from '../../common/audit/audit-event';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ObservabilityService, parseRootAlertStatus, ROOT_ALERT_NOTE_MAX } from './observability.service';

class ResolveRootAlertDto {
  @IsOptional()
  @IsString()
  @MaxLength(ROOT_ALERT_NOTE_MAX)
  note?: string;
}

/** A paging parameter: absent, or a number (out-of-range values are clamped later). Anything else is a 400. */
function pagingNumber(name: string, raw: string | undefined): number | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new BadRequestException(`Query parameter "${name}" must be a number`);
  return Math.floor(n);
}

@Controller('observability')
@UseGuards(JwtAuthGuard, ManagementPermissionGuard)
export class ObservabilityController {
  constructor(
    private readonly observability: ObservabilityService,
    private readonly auditSink: AuditSinkService,
  ) {}

  @Get('root-alerts')
  @RequireManagementPermission('canViewRootAlerts')
  async listRootAlerts(@Query('limit') limit?: string, @Query('status') status?: string) {
    const take = pagingNumber('limit', limit) ?? 100;
    const filter = parseRootAlertStatus(status);
    // No `status`: the plain array an older dashboard expects during a rollout (open alerts).
    if (status === undefined) return this.observability.listRootAlerts(take, filter);
    const [items, counts] = await Promise.all([
      this.observability.listRootAlerts(take, filter),
      this.observability.rootAlertCounts(),
    ]);
    return { items, counts };
  }

  @Patch('root-alerts/:id/read')
  @RequireManagementPermission('canViewRootAlerts')
  async markRootAlertRead(@Param('id') id: string) {
    return this.observability.markRootAlertRead(id);
  }

  /** Marks the alert done (resolved) and read; an optional short note says what was done. */
  @Patch('root-alerts/:id/resolve')
  @RequireManagementPermission('canViewRootAlerts')
  async resolveRootAlert(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() body: ResolveRootAlertDto = {},
  ) {
    return this.observability.resolveRootAlert(id, user.sub, body?.note);
  }

  /** Opens a done alert again. */
  @Patch('root-alerts/:id/reopen')
  @RequireManagementPermission('canViewRootAlerts')
  async reopenRootAlert(@Param('id') id: string) {
    return this.observability.reopenRootAlert(id);
  }

  /** Marks every read, still open alert done. */
  @Post('root-alerts/resolve-read')
  @RequireManagementPermission('canViewRootAlerts')
  async resolveReadRootAlerts(@CurrentUser() user: JwtPayload) {
    return this.observability.resolveReadRootAlerts(user.sub);
  }

  @Get('audit-logs')
  @RequireManagementPermission('canViewAuditLogs')
  async listAuditLogs(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('severity') severity?: string,
    @Query('success') success?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('asOf') asOf?: string,
  ) {
    const pageNo = pagingNumber('page', page);
    const pageSize = pagingNumber('limit', limit);
    return this.observability.listAuditLogs({
      asOf: asOf?.trim() || undefined,
      page: pageNo,
      limit: pageSize,
      search: search?.trim() || undefined,
      severity: severity?.trim() || undefined,
      success: success?.trim() || undefined,
      dateFrom: dateFrom?.trim() || undefined,
      dateTo: dateTo?.trim() || undefined,
    });
  }

  @Get('audit-logs/:id')
  @RequireManagementPermission('canViewAuditLogs')
  async getAuditLog(@Param('id') id: string) {
    const row = await this.observability.getAuditLogById(id);
    if (!row) throw new NotFoundException('Audit log not found');
    return row;
  }

  /** Where audit records are forwarded and how the pipe is doing; destinations are redacted. */
  @Get('audit-sink')
  @RequireManagementPermission('canViewAuditLogs')
  auditSinkStatus() {
    return this.auditSink.stats();
  }

  /**
   * Sends one synthetic audit event to every configured destination and
   * reports whether each accepted it. Root only: it emits traffic to an
   * external system.
   */
  @Post('audit-sink/test')
  @RequireManagementPermission('canViewAuditLogs')
  @UseGuards(RootRoleGuard)
  async auditSinkTest(@CurrentUser() user: JwtPayload, @Req() req: RequestWithTraceId) {
    if (!this.auditSink.enabled) {
      return { ok: false, enabled: false, targets: [], problems: this.auditSink.problems };
    }
    const result = await this.auditSink.sendTestEvent(
      toAuditEvent({
        source: 'test',
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        actorRole: 'ROOT',
        action: 'AUDIT_SINK_TEST',
        resourceType: 'audit-sink',
        resourceId: null,
        severity: 'LOW',
        success: true,
      }),
    );
    return { ...result, enabled: true, problems: this.auditSink.problems };
  }
}
