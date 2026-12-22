import { Body, Controller, Get, Header, Logger, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { RequestWithTraceId } from '../../common/middleware/trace-id.middleware';
import { ObservabilityService } from '../observability/observability.service';
import { LaunchPricingService } from './launch-pricing.service';

/** Root console: read and replace the launch pricing setting. ROOT only, recorded in the audit log. */
@Controller('admin/console/launch-pricing')
@UseGuards(JwtAuthGuard, RootRoleGuard)
export class LaunchPricingAdminController {
  private readonly logger = new Logger(LaunchPricingAdminController.name);

  constructor(
    private readonly launchPricing: LaunchPricingService,
    private readonly observability: ObservabilityService,
  ) {}

  @Get()
  get() {
    return this.launchPricing.getPublic();
  }

  @Put()
  async set(@CurrentUser() user: JwtPayload, @Req() req: RequestWithTraceId, @Body() body: unknown) {
    const startedAt = Date.now();
    const { before, after } = await this.launchPricing.set(body);
    await this.observability
      .captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: user.sub,
        action: 'LAUNCH_PRICING_UPDATED',
        resourceType: 'system_setting',
        resourceId: 'pricing.launch',
        severity: 'MEDIUM',
        success: true,
        latencyMs: Date.now() - startedAt,
        beforeJson: { ...before },
        afterJson: { ...after },
      })
      .catch((err) => this.logger.warn(`Launch pricing audit entry not written: ${err?.message ?? err}`));
    return this.launchPricing.getPublic();
  }
}
