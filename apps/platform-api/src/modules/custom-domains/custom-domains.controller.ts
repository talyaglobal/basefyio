import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { CustomDomainsService } from './custom-domains.service';

/** A project's custom domains for its API (feedback #1). Dashboard sessions only, never API keys. */
@Controller('projects/:projectId/custom-domains')
@UseGuards(JwtAuthGuard)
export class CustomDomainsController {
  constructor(private readonly domains: CustomDomainsService) {}

  @Get()
  list(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.domains.overview(projectId, user.sub);
  }

  // Per client on top of the app-wide limit; the service also caps adds per project and user per day.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  add(@Param('projectId') projectId: string, @Body() body: { hostname?: unknown }, @CurrentUser() user: JwtPayload) {
    return this.domains.add(projectId, user.sub, body ?? {});
  }

  // Each press runs public DNS lookups; presses within 10 s reuse the last answer.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post(':domainId/verify')
  verify(@Param('projectId') projectId: string, @Param('domainId') domainId: string, @CurrentUser() user: JwtPayload) {
    return this.domains.verify(projectId, user.sub, domainId);
  }

  @Get(':domainId/manifest')
  manifest(@Param('projectId') projectId: string, @Param('domainId') domainId: string, @CurrentUser() user: JwtPayload) {
    return this.domains.manifest(projectId, user.sub, domainId);
  }

  @Delete(':domainId')
  remove(@Param('projectId') projectId: string, @Param('domainId') domainId: string, @CurrentUser() user: JwtPayload) {
    return this.domains.remove(projectId, user.sub, domainId);
  }
}
