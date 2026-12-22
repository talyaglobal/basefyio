import { Controller, Get, Header } from '@nestjs/common';
import { LaunchPricingService } from './launch-pricing.service';

/**
 * Public: the launch pricing window the website pricing page reads. No session
 * or key, like GET /billing/plans. Kept apart from BillingController so the
 * payment routes are untouched.
 */
@Controller('billing')
export class LaunchPricingController {
  constructor(private readonly launchPricing: LaunchPricingService) {}

  @Get('launch-pricing')
  @Header('Cache-Control', 'public, max-age=60')
  get() {
    return this.launchPricing.getPublic();
  }
}
