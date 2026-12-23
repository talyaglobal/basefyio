import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  UseGuards,
  Req,
} from '@nestjs/common';
import { TeamsService } from './teams.service';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { JwtOnly, Scopes } from '../api-tokens/scopes.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { ObservabilityService } from '../observability/observability.service';
import { RequestWithTraceId } from '../../common/middleware/trace-id.middleware';
import { UpdateTeamSecurityDto } from './dto/update-team-security.dto';
import { optionalLocale } from '../../common/utils/optional-locale';
import { parseSendInviteBody } from './dto/send-invite.body';

@Controller('teams')
@UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
export class TeamsController {
  constructor(
    private readonly teamsService: TeamsService,
    private readonly observability: ObservabilityService,
  ) {}

  @JwtOnly()
  @Post()
  async create(
    @Body() body: { name: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.create(body?.name, user.sub);
  }

  @Scopes('team:read')
  @Get()
  async findAll(@CurrentUser() user: JwtPayload) {
    return this.teamsService.findAllForUser(user.sub);
  }

  @JwtOnly()
  @Get('active')
  async getActive(@CurrentUser() user: JwtPayload) {
    const teamId = await this.teamsService.getActiveTeamId(user.sub);
    return { teamId };
  }

  @JwtOnly()
  @Put('active')
  async setActive(
    @Body() body: { teamId: string },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.setActiveTeam(user.sub, body?.teamId);
  }

  @JwtOnly()
  @Get('invites')
  async myInvites(@CurrentUser() user: JwtPayload) {
    return this.teamsService.listPendingInvites(user.sub);
  }

  @JwtOnly()
  @Post('invites/:id/accept')
  async acceptInvite(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.acceptInvite(id, user.sub);
  }

  @JwtOnly()
  @Post('invites/:id/decline')
  async declineInvite(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.declineInvite(id, user.sub);
  }

  @Scopes('team:write')
  @Patch(':id')
  async updateTeam(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body() body: { name: string },
    @CurrentUser() user: JwtPayload,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.updateTeamName(id, user.sub, body?.name);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_UPDATED',
        resourceType: 'team',
        resourceId: id,
        severity: 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_UPDATED',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @Scopes('team:read')
  @Get(':id/members')
  async listMembers(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.listMembers(id, user.sub);
  }

  @Scopes('team:read')
  @Get(':id/invites')
  async listTeamInvites(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.listTeamInvites(id, user.sub);
  }

  @Scopes('team:write')
  @Post(':id/invites')
  async sendInvite(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body() body: { usernameOrEmail?: string; email?: string; role?: string; locale?: string | null },
    @CurrentUser() user: JwtPayload,
  ) {
    // A malformed body is a 400 naming the field, before anything is sent or recorded (#562).
    const usernameOrEmail = parseSendInviteBody(body);
    const locale = optionalLocale(body.locale);
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.sendInvite(id, user.sub, usernameOrEmail, locale);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_INVITE_SENT',
        resourceType: 'team',
        resourceId: id,
        severity: 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { usernameOrEmail },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_INVITE_SENT',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @Scopes('team:write')
  @Delete(':id/invites/:inviteId')
  async cancelInvite(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Param('inviteId') inviteId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.cancelInvite(id, inviteId, user.sub);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_INVITE_CANCELLED',
        resourceType: 'team',
        resourceId: id,
        severity: 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { inviteId },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_INVITE_CANCELLED',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { inviteId },
      });
      throw err;
    }
  }

  @Scopes('team:write')
  @Post(':id/invites/:inviteId/reinvite')
  async reInvite(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Param('inviteId') inviteId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.reInvite(id, inviteId, user.sub);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_REINVITE_SENT',
        resourceType: 'team',
        resourceId: id,
        severity: 'LOW',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { inviteId },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_REINVITE_SENT',
        resourceType: 'team',
        resourceId: id,
        severity: 'MEDIUM',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { inviteId },
      });
      throw err;
    }
  }

  @Scopes('team:write')
  @Patch(':id/members/:userId/role')
  async updateMemberRole(
    @Param('id') id: string,
    @Param('userId') targetUserId: string,
    @Body() body: { role: 'ADMIN' | 'MEMBER' },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.updateMemberRole(id, user.sub, targetUserId, body?.role);
  }

  @Scopes('team:write')
  @Delete(':id/members/:userId')
  async removeMember(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Param('userId') userId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.removeMember(id, user.sub, userId);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_MEMBER_REMOVED',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { targetUserId: userId },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_MEMBER_REMOVED',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { targetUserId: userId },
      });
      throw err;
    }
  }

  @JwtOnly()
  @Post(':id/leave')
  async leaveTeam(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.teamsService.leaveTeam(id, user.sub);
  }

  @JwtOnly()
  @Post(':id/transfer-ownership')
  async transferOwnership(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @Body('userId') newOwnerId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.transferOwnership(id, user.sub, newOwnerId);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_OWNERSHIP_TRANSFERRED',
        resourceType: 'team',
        resourceId: id,
        severity: 'CRITICAL',
        success: true,
        latencyMs: Date.now() - startedAt,
        metadataJson: { newOwnerId },
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_OWNERSHIP_TRANSFERRED',
        resourceType: 'team',
        resourceId: id,
        severity: 'CRITICAL',
        success: false,
        latencyMs: Date.now() - startedAt,
        metadataJson: { newOwnerId },
      });
      throw err;
    }
  }

  @Scopes('team:read')
  @Get(':id/role-permissions')
  async getRolePermissions(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.getRolePermissions(id, user.sub);
  }

  @JwtOnly()
  @Put(':id/role-permissions/:role')
  async updateRolePermissions(
    @Param('id') id: string,
    @Param('role') role: 'ADMIN' | 'MEMBER',
    @Body() body: {
      canRenameTeam?: boolean;
      canInviteMembers?: boolean;
      canRemoveMembers?: boolean;
      canManageIntegrations?: boolean;
    },
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.updateRolePermissions(id, user.sub, role, body);
  }

  @JwtOnly()
  @Delete(':id')
  async deleteTeam(
    @Req() req: RequestWithTraceId,
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.teamsService.deleteTeam(id, user.sub);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_DELETED_BY_OWNER',
        resourceType: 'team',
        resourceId: id,
        severity: 'CRITICAL',
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'TEAM_DELETED_BY_OWNER',
        resourceType: 'team',
        resourceId: id,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  // The dashboard's security page has called these two since the two-factor
  // policy shipped; the service existed, the routes did not, and the page
  // showed a 404 as "could not load".
  @Scopes('team:read')
  @Get(':id/security')
  async getSecurity(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.teamsService.getSecurity(id, user.sub);
  }

  @JwtOnly()
  @Patch(':id/security')
  async updateSecurity(
    @Param('id') id: string,
    @Body() body: UpdateTeamSecurityDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.teamsService.setRequireMfa(id, user.sub, body.requireMfa);
  }
}
