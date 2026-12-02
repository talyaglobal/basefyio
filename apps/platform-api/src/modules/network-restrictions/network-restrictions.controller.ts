import { Body, Controller, Get, Param, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { NetworkRestrictionsService } from './network-restrictions.service';

@Controller('projects/:projectId/network-restrictions')
@UseGuards(JwtAuthGuard)
export class NetworkRestrictionsController {
  constructor(private readonly restrictions: NetworkRestrictionsService) {}

  @Get()
  get(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.restrictions.get(projectId, user.sub);
  }

  @Put()
  set(
    @Param('projectId') projectId: string,
    @Body() body: { enabled?: unknown; allowedCidrs?: unknown; tlsRequired?: unknown; confirmLockout?: unknown },
    @CurrentUser() user: JwtPayload,
    @Req() req: { ip?: string; headers: Record<string, string | string[] | undefined> },
  ) {
    const forwarded = req.headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    return this.restrictions.set(projectId, user.sub, body ?? {}, first || req.ip || null);
  }
}
