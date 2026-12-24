import {
  BadRequestException,
  Controller,
  Get,
  Post,
  Body,
  Req,
  Res,
  UseGuards,
  RawBodyRequest,
  Headers,
  HttpCode,
  Logger,
  Query,
  Patch,
  Param,
  Delete,
} from '@nestjs/common';
import { Request, Response } from 'express';

const BILLING_ACCOUNT_FIELDS = [
  'companyName', 'taxId', 'vatNumber', 'addressLine1', 'addressLine2', 'city',
  'state', 'postalCode', 'country', 'billingEmail', 'phone',
] as const;
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { JwtOrPlatformTokenGuard } from '../api-tokens/jwt-or-platform-token.guard';
import { ScopesGuard } from '../api-tokens/scopes.guard';
import { Scopes } from '../api-tokens/scopes.decorator';
import { ManagementPermissionGuard } from '../../common/guards/management-permission.guard';
import { RequireManagementPermission } from '../../common/decorators/management-permission.decorator';
import { BillingService } from './billing.service';
import { UsageService } from './usage.service';
import { ProjectCostService } from './project-cost.service';
import { PayPalService } from './paypal.service';
import { PayfyioService } from './payfyio.service';
import { StripeService } from '../stripe/stripe.service';
import { ObservabilityService } from '../observability/observability.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { RequestWithTraceId } from '../../common/middleware/trace-id.middleware';
import { withInsightCodes } from '../../common/text-codes/console-texts';

const EMAIL_REPORTS_KEY = 'email_reports_config';

/** How long a handled Stripe event id is remembered; Stripe retries for up to 3 days. */
const WEBHOOK_SEEN_TTL_SECONDS = 3 * 24 * 60 * 60;

/**
 * How long a Stripe event being handled holds its claim. A process that dies
 * mid-handler (a rolling deploy, an OOM kill) never releases it; the claim then
 * runs out and Stripe's next retry is handled instead of acknowledged.
 */
const WEBHOOK_PROCESSING_TTL_SECONDS = 10 * 60;
const WEBHOOK_CLAIM_PROCESSING = 'processing';
const WEBHOOK_CLAIM_DONE = 'done';

/** Payfyio retries for about 70 hours; a handled event id is remembered for a week. */
const PAYFYIO_SEEN_TTL_SECONDS = 7 * 24 * 60 * 60;

@Controller('billing')
export class BillingController {
  private readonly logger = new Logger(BillingController.name);

  constructor(
    private readonly billing: BillingService,
    private readonly usage: UsageService,
    private readonly projectCosts: ProjectCostService,
    private readonly stripe: StripeService,
    private readonly observability: ObservabilityService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly paypal: PayPalService,
    private readonly payfyio?: PayfyioService,
  ) {}

  @Get('plans')
  async getPlans() {
    return this.billing.listPlans();
  }

  /** Public: the pricing page lists the same usage rates the Billing page shows. */
  @Get('rates')
  async getRates() {
    return this.projectCosts.getPublicRates();
  }

  @UseGuards(JwtAuthGuard)
  @Get('card-gate')
  async getCardGate(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) teamId = await this.billing.getUserActiveTeamId(userId);
    return this.billing.cardGate(teamId, userId);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('subscription')
  async getSubscription(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) {
      teamId = await this.billing.getUserActiveTeamId(userId);
    }
    return this.billing.getTeamSubscriptionForUser(teamId, userId);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('usage')
  async getUsage(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) {
      teamId = await this.billing.getUserActiveTeamId(userId);
    }
    await this.billing.verifyCanViewBilling(teamId, userId);
    return this.usage.getTeamUsage(teamId);
  }

  /**
   * Per-project cost breakdown for the current billing period. Customers only
   * ever see priced figures; the raw infrastructure cost stays in management.
   */
  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('project-costs')
  async getProjectCosts(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) {
      teamId = await this.billing.getUserActiveTeamId(userId);
    }
    await this.billing.verifyCanViewBilling(teamId, userId);
    return this.projectCosts.getTeamReport(teamId);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('invoices')
  async getInvoices(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) {
      teamId = await this.billing.getUserActiveTeamId(userId);
    }
    return this.billing.getInvoices(teamId, userId);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('invoices/:invoiceId/pdf')
  async downloadInvoicePdf(
    @Req() req: any,
    @Param('invoiceId') invoiceId: string,
    @Res() res: Response,
    @Query('teamId') teamId?: string,
    @Query('type') type?: string,
  ) {
    const userId = req.user.sub;
    const resolvedTeam = teamId || (await this.billing.getUserActiveTeamId(userId));
    const kind = type === 'receipt' ? 'receipt' : 'invoice';
    const pdf = await this.billing.generateInvoicePdf(resolvedTeam, userId, invoiceId, kind);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${kind}-${invoiceId}.pdf"`,
      'Content-Length': pdf.length,
    });
    res.end(pdf);
  }

  @UseGuards(JwtAuthGuard)
  @Post('student-verification/request')
  async requestStudentOtp(
    @Req() req: any,
    @Body() body: { email: string; teamId?: string },
  ) {
    const userId = req.user.sub;
    const teamId = body.teamId || (await this.billing.getUserActiveTeamId(userId));
    return this.billing.requestStudentOtp(teamId, userId, body.email);
  }

  @UseGuards(JwtAuthGuard)
  @Post('student-verification/confirm')
  async confirmStudentOtp(
    @Req() req: any,
    @Body() body: { email: string; code: string; teamId?: string },
  ) {
    const userId = req.user.sub;
    const teamId = body.teamId || (await this.billing.getUserActiveTeamId(userId));
    return this.billing.confirmStudentOtp(teamId, userId, body.email, body.code);
  }

  @UseGuards(JwtAuthGuard)
  @Post('checkout')
  async createCheckout(
    @Req() req: any,
    @Body() body: { teamId: string; planName: string; successUrl: string; cancelUrl: string },
  ) {
    return this.billing.createCheckoutSession(
      body.teamId,
      req.user.sub,
      body.planName,
      body.successUrl,
      body.cancelUrl,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('portal')
  async createPortal(
    @Req() req: any,
    @Body() body: { teamId: string; returnUrl: string },
  ) {
    return this.billing.createPortalSession(body.teamId, req.user.sub, body.returnUrl);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('account')
  async getBillingAccount(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) teamId = await this.billing.getUserActiveTeamId(userId);
    await this.billing.verifyCanViewBilling(teamId, userId);
    return this.billing.getBillingAccount(teamId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('account')
  async updateBillingAccount(
    @Req() req: any,
    @Body() body: {
      teamId: string;
      companyName?: string;
      taxId?: string;
      vatNumber?: string;
      addressLine1?: string;
      addressLine2?: string;
      city?: string;
      state?: string;
      postalCode?: string;
      country?: string;
      billingEmail?: string;
      phone?: string;
    },
  ) {
    const { teamId, ...rest } = body;
    // Only the billing-address fields, and only text: the body is free-form and `data` reaches
    // prisma.billingAccount.upsert (SEC-1218-18).
    const data: Record<string, string> = {};
    for (const key of BILLING_ACCOUNT_FIELDS) {
      const v = (rest as Record<string, unknown>)[key];
      if (v === undefined) continue;
      if (typeof v !== 'string' || v.length > 300) throw new BadRequestException(`${key} must be a text of at most 300 characters`);
      data[key] = v;
    }
    const extra = Object.keys(rest).filter((k) => !(BILLING_ACCOUNT_FIELDS as readonly string[]).includes(k));
    if (extra.length) throw new BadRequestException(`Unknown field "${extra[0].slice(0, 40)}"`);
    return this.billing.upsertBillingAccount(teamId, req.user.sub, data as any);
  }

  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('payment-method')
  async getPaymentMethod(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) teamId = await this.billing.getUserActiveTeamId(userId);
    return this.billing.getPaymentMethod(teamId, userId);
  }

  /** Create a SetupIntent for adding a card via Stripe Elements */
  @UseGuards(JwtAuthGuard)
  @Post('setup-intent')
  async createSetupIntent(
    @Req() req: any,
    @Body() body: { teamId: string },
  ) {
    return this.billing.createSetupIntent(body.teamId, req.user.sub);
  }

  /** Attach payment method after card is confirmed */
  @UseGuards(JwtAuthGuard)
  @Post('attach-payment-method')
  async attachPaymentMethod(
    @Req() req: any,
    @Body() body: { teamId: string; paymentMethodId: string; makeDefault?: boolean },
  ) {
    return this.billing.attachPaymentMethod(body.teamId, req.user.sub, body.paymentMethodId, body.makeDefault !== false);
  }

  /** Every saved card, the default marked, and whether the last one may be removed. */
  @UseGuards(JwtOrPlatformTokenGuard, ScopesGuard)
  @Scopes('billing:read')
  @Get('payment-methods')
  async listPaymentMethods(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) teamId = await this.billing.getUserActiveTeamId(userId);
    return this.billing.listPaymentMethods(teamId, userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('payment-methods/:paymentMethodId/default')
  async setDefaultPaymentMethod(
    @Req() req: any,
    @Param('paymentMethodId') paymentMethodId: string,
    @Body() body: { teamId: string },
  ) {
    return this.billing.setDefaultPaymentMethod(body.teamId, req.user.sub, paymentMethodId);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('payment-methods/:paymentMethodId')
  async removePaymentMethod(
    @Req() req: any,
    @Param('paymentMethodId') paymentMethodId: string,
    @Query('teamId') teamId?: string,
  ) {
    const userId = req.user.sub;
    if (!teamId) teamId = await this.billing.getUserActiveTeamId(userId);
    return this.billing.removePaymentMethod(teamId, userId, paymentMethodId);
  }

  /** The three steps of a move to Free and what blocks each. */
  @UseGuards(JwtAuthGuard)
  @Post('downgrade-preview')
  async previewDowngrade(@Req() req: any, @Body() body: { teamId: string }) {
    return this.billing.previewDowngrade(body.teamId, req.user.sub);
  }

  /** Pay what is owed, check the Free limits, then switch (at the end of a paid period). */
  @UseGuards(JwtAuthGuard)
  @Post('downgrade')
  async downgrade(@Req() req: any, @Body() body: { teamId: string }) {
    return this.billing.downgradeToFree(body.teamId, req.user.sub);
  }

  /** Cancel subscription at period end */
  @UseGuards(JwtAuthGuard)
  @Post('cancel')
  async cancelSubscription(
    @Req() req: any,
    @Body() body: { teamId: string },
  ) {
    return this.billing.cancelSubscription(body.teamId, req.user.sub);
  }

  /** Resume a canceled subscription */
  @UseGuards(JwtAuthGuard)
  @Post('resume')
  async resumeSubscription(
    @Req() req: any,
    @Body() body: { teamId: string },
  ) {
    return this.billing.resumeSubscription(body.teamId, req.user.sub);
  }

  /** Change subscription plan */
  @UseGuards(JwtAuthGuard)
  @Post('change-plan')
  async changePlan(
    @Req() req: any,
    @Body() body: { teamId: string; planName: string },
  ) {
    return this.billing.changePlan(body.teamId, req.user.sub, body.planName);
  }

  @UseGuards(JwtAuthGuard)
  @Post('preview-plan-change')
  async previewPlanChange(
    @Req() req: any,
    @Body() body: { teamId: string; planName: string },
  ) {
    return this.billing.previewPlanChange(body.teamId, req.user.sub, body.planName);
  }

  @UseGuards(JwtAuthGuard)
  @Post('retry-payment')
  async retryPayment(
    @Req() req: any,
    @Body() body: { teamId: string; paymentMethodId?: string; invoiceId?: string },
  ) {
    return this.billing.retryPayment(body.teamId, req.user.sub, body.paymentMethodId, body.invoiceId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('paypal/config')
  paypalConfig() {
    return { enabled: this.paypal.isEnabled() };
  }

  @UseGuards(JwtAuthGuard)
  @Post('invoices/:invoiceId/paypal-order')
  async createPayPalOrder(@Req() req: any, @Param('invoiceId') invoiceId: string, @Body() body: { teamId: string }) {
    return this.billing.createPayPalOrder(body.teamId, req.user.sub, invoiceId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('paypal/capture')
  async capturePayPal(@Req() req: any, @Body() body: { teamId: string; orderId: string }) {
    return this.billing.capturePayPalOrder(body.teamId, req.user.sub, body.orderId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('payfyio/config')
  payfyioConfig() {
    return { enabled: !!this.payfyio?.isEnabled() };
  }

  @UseGuards(JwtAuthGuard)
  @Post('invoices/:invoiceId/payfyio-session')
  async createPayfyioInvoiceSession(@Req() req: any, @Param('invoiceId') invoiceId: string, @Body() body: { teamId: string }) {
    return this.billing.createPayfyioInvoiceSession(body.teamId, req.user.sub, invoiceId);
  }

  /** A failed renewal or upgrade (no invoice row): whether Payfyio can pay it, and how much. */
  @UseGuards(JwtAuthGuard)
  @Get('payfyio/debt')
  async payfyioDebt(@Req() req: any, @Query('teamId') teamId?: string) {
    const userId = req.user.sub;
    if (!teamId) teamId = await this.billing.getUserActiveTeamId(userId);
    return this.billing.getPayfyioDebt(teamId!, userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('payfyio/debt-session')
  async createPayfyioDebtSession(@Req() req: any, @Body() body: { teamId: string }) {
    return this.billing.createPayfyioDebtSession(body.teamId, req.user.sub);
  }

  /**
   * Payfyio webhook: signed over the raw body, no JWT. The event id is remembered
   * only after it was handled, so a failed attempt is retried; concurrent or
   * repeated deliveries are safe because settlement itself is idempotent.
   */
  @Post('payfyio/webhook')
  @HttpCode(200)
  async handlePayfyioWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('payfyio-signature') signature: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Record<string, unknown>> {
    if (!this.payfyio?.isEnabled()) {
      res.status(404);
      return { error: 'Not available' };
    }
    if (!req.rawBody) {
      res.status(400);
      return { error: 'Missing raw body' };
    }
    const verified = this.payfyio.verifyWebhook(req.rawBody, signature);
    if ('error' in verified) {
      if (verified.error === 'stale') {
        this.logger.warn('Payfyio webhook refused: valid signature older than 300 s (late delivery, replay or clock skew)');
        // Signed by Payfyio but refused: if it reports money taken, it would never be applied. Tell the operators.
        if (verified.event) await this.billing.alertStalePayfyioWebhook(verified.event).catch(() => undefined);
      } else {
        this.logger.warn('Payfyio webhook refused: invalid signature');
      }
      res.status(400);
      return { error: 'Webhook signature verification failed' };
    }
    const event = verified.event;
    const seenKey = `payfyio:evt:${event.id}`;
    try {
      if (await this.redis.getClient().get(seenKey)) return { received: true, duplicate: true };
    } catch (err: any) {
      this.logger.warn(`Payfyio webhook de-duplication unavailable: ${err.message}`);
    }

    try {
      const outcome = await this.billing.handlePayfyioEvent(event);
      this.logger.log(`Payfyio webhook ${event.id} (${event.type}): ${outcome}`);
    } catch (err: any) {
      this.logger.error(`Payfyio webhook handler error for ${event.type} ${event.id}: ${err.message}`);
      res.status(500);
      return { error: 'Webhook handler failed; the delivery will be retried' };
    }
    try {
      await this.redis.getClient().set(seenKey, '1', 'EX', PAYFYIO_SEEN_TTL_SECONDS);
    } catch {
      // Not remembered: a redelivery is handled again, and settlement is idempotent.
    }
    return { received: true };
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Get('management/plans')
  async managementPlans() {
    return this.billing.listManagementPlans();
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Patch('management/plans/:planName')
  async updateManagementPlan(
    @Req() req: RequestWithTraceId,
    @Param('planName') planName: string,
    @Body()
    body: {
      displayName?: string;
      priceMonthly?: number;
      maxProjects?: number | null;
      maxStorageBytes?: string | null;
      maxTeamMembers?: number | null;
      maxDbSizeBytes?: string | null;
      maxApiRequests?: number | null;
      maxBandwidthBytes?: string | null;
      maxMau?: number | null;
      /** Default pooler connection cap per project database; null = platform default. */
      maxDbConnections?: number | null;
      isPublic?: boolean;
    },
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.billing.updateManagementPlan(planName, {
        displayName: body.displayName,
        priceMonthly: body.priceMonthly,
        maxProjects: body.maxProjects,
        maxStorageBytes:
          body.maxStorageBytes === undefined
            ? undefined
            : body.maxStorageBytes === null
              ? null
              : BigInt(body.maxStorageBytes),
        maxTeamMembers: body.maxTeamMembers,
        maxDbSizeBytes:
          body.maxDbSizeBytes === undefined
            ? undefined
            : body.maxDbSizeBytes === null
              ? null
              : BigInt(body.maxDbSizeBytes),
        maxApiRequests: body.maxApiRequests,
        maxBandwidthBytes:
          body.maxBandwidthBytes === undefined
            ? undefined
            : body.maxBandwidthBytes === null
              ? null
              : BigInt(body.maxBandwidthBytes),
        maxMau: body.maxMau,
        maxDbConnections: body.maxDbConnections,
        isPublic: body.isPublic,
      });
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_PLAN_UPDATED',
        resourceType: 'plan',
        resourceId: planName,
        severity: 'HIGH',
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_PLAN_UPDATED',
        resourceType: 'plan',
        resourceId: planName,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Post('management/plans')
  async createManagementPlan(
    @Req() req: RequestWithTraceId,
    @Body()
    body: {
      name: string;
      displayName: string;
      priceMonthly?: number;
      maxProjects?: number | null;
      maxStorageBytes?: string | null;
      maxTeamMembers?: number | null;
      maxDbSizeBytes?: string | null;
      maxApiRequests?: number | null;
      maxBandwidthBytes?: string | null;
      maxMau?: number | null;
      isPublic?: boolean;
    },
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.billing.createManagementPlan({
        name: body.name,
        displayName: body.displayName,
        priceMonthly: body.priceMonthly,
        maxProjects: body.maxProjects,
        maxStorageBytes:
          body.maxStorageBytes === undefined
            ? undefined
            : body.maxStorageBytes === null
              ? null
              : BigInt(body.maxStorageBytes),
        maxTeamMembers: body.maxTeamMembers,
        maxDbSizeBytes:
          body.maxDbSizeBytes === undefined
            ? undefined
            : body.maxDbSizeBytes === null
              ? null
              : BigInt(body.maxDbSizeBytes),
        maxApiRequests: body.maxApiRequests,
        maxBandwidthBytes:
          body.maxBandwidthBytes === undefined
            ? undefined
            : body.maxBandwidthBytes === null
              ? null
              : BigInt(body.maxBandwidthBytes),
        maxMau: body.maxMau,
        isPublic: body.isPublic,
      });
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_PLAN_CREATED',
        resourceType: 'plan',
        resourceId: body.name,
        severity: 'HIGH',
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_PLAN_CREATED',
        resourceType: 'plan',
        resourceId: body.name,
        severity: 'HIGH',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Delete('management/plans/:planName')
  async deleteManagementPlan(
    @Req() req: RequestWithTraceId,
    @Param('planName') planName: string,
  ) {
    const startedAt = Date.now();
    try {
      const result = await this.billing.deleteManagementPlan(planName);
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_PLAN_DELETED',
        resourceType: 'plan',
        resourceId: planName,
        severity: 'CRITICAL',
        success: true,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (err) {
      await this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_PLAN_DELETED',
        resourceType: 'plan',
        resourceId: planName,
        severity: 'CRITICAL',
        success: false,
        latencyMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUserPackages')
  @Get('management/user-packages')
  async managementUserPackages(@Query('userIds') userIds?: string) {
    if (userIds?.trim()) {
      const ids = userIds
        .split(',')
        .map((s) => s.trim())
        .filter((id) => id.length > 0);
      return this.billing.listManagementUserPackagesForUserIds(ids);
    }
    return this.billing.listManagementUserPackages();
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManageUserPackages')
  @Patch('management/user-packages/:userId')
  async updateManagementUserPackage(
    @Param('userId') userId: string,
    @Body('planName') planName: string,
  ) {
    return this.billing.updateManagementUserPackage(userId, planName);
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Get('management/email-reports')
  async getEmailReportsConfig() {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: EMAIL_REPORTS_KEY },
    });
    return (row?.value as any) ?? {
      schedule: { daily: false, weekly: false, monthly: false, yearly: false },
      content: {
        newUsers: true,
        newProjects: true,
        deletedProjects: true,
        newTeams: true,
        deletedTeams: true,
        searchConsole: true,
        analytics: true,
        stripe: true,
      },
    };
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Patch('management/email-reports')
  async updateEmailReportsConfig(
    @Body() body: { schedule?: Record<string, boolean>; content?: Record<string, boolean> },
  ) {
    const current = await this.prisma.systemSetting.findUnique({
      where: { key: EMAIL_REPORTS_KEY },
    });
    const prev = (current?.value as any) ?? {
      schedule: { daily: false, weekly: false, monthly: false, yearly: false },
      content: {},
    };
    const next = {
      schedule: { ...prev.schedule, ...(body.schedule || {}) },
      content: { ...prev.content, ...(body.content || {}) },
    };
    await this.prisma.systemSetting.upsert({
      where: { key: EMAIL_REPORTS_KEY },
      create: { key: EMAIL_REPORTS_KEY, value: next },
      update: { value: next },
    });
    return next;
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Get('management/stripe-overview')
  async stripeOverview() {
    if (!this.stripe.isEnabled()) {
      return withInsightCodes({ configured: false, message: 'Stripe is not configured.' });
    }

    const client = this.stripe.getClient();

    const [chargesAll, balanceAll, invoicesAll, subscriptionsAll, customersAll, dbSubs, teams, plans] =
      await Promise.all([
        client.charges.list({ limit: 100, expand: ['data.customer'] }),
        client.balanceTransactions.list({ limit: 100, expand: ['data.source'] }),
        client.invoices.list({ limit: 100, expand: ['data.customer', 'data.subscription'] }),
        client.subscriptions.list({ limit: 100, status: 'all', expand: ['data.customer', 'data.plan'] }).autoPagingToArray({ limit: 1000 }),
        client.customers.list({ limit: 100 }).autoPagingToArray({ limit: 1000 }),
        this.prisma.subscription.findMany({
          where: { stripeCustomerId: { not: null } },
          select: { stripeCustomerId: true, team: { select: { name: true } } },
        }),
        this.prisma.team.findMany({ select: { id: true, name: true } }),
        this.prisma.plan.findMany({ where: { stripePriceId: { not: null } }, select: { stripePriceId: true, displayName: true } }),
      ]);

    // The Stripe account can be shared with other products. Keep only what belongs to a basefyio
    // team: the customer id is on one of our subscriptions, or the customer/subscription carries a teamId.
    const teamNameById = new Map(teams.map((t) => [t.id, t.name]));
    const teamNameByCustomer = new Map(dbSubs.map((d) => [d.stripeCustomerId as string, d.team.name]));
    const planByPrice = new Map(plans.map((p) => [p.stripePriceId as string, p.displayName]));
    const teamOf = (customer: unknown, metadata?: Record<string, string> | null): string | null => {
      const id = typeof customer === 'string' ? customer : (customer as { id?: string } | null)?.id;
      const meta = (typeof customer === 'object' && customer ? (customer as { metadata?: Record<string, string> }).metadata : null) ?? {};
      return (
        (id && teamNameByCustomer.get(id)) ||
        teamNameById.get(metadata?.teamId ?? '') ||
        teamNameById.get(meta.teamId ?? '') ||
        null
      );
    };
    const charges = { data: chargesAll.data.filter((c) => teamOf(c.customer, c.metadata)) };
    const balanceTxns = {
      data: balanceAll.data.filter((t) => typeof t.source === 'object' && t.source && 'customer' in t.source && teamOf((t.source as { customer?: unknown }).customer)),
    };
    const invoices = { data: invoicesAll.data.filter((i) => teamOf(i.customer, (i.subscription as { metadata?: Record<string, string> } | null)?.metadata)) };
    const subscriptions = { data: subscriptionsAll.filter((s) => teamOf(s.customer, s.metadata)) };
    const customers = { data: customersAll.filter((c) => teamOf(c)) };

    // Revenue summary from balance transactions
    const revenueTxns = balanceTxns.data.filter(
      (t) => t.type === 'charge' && t.status === 'available',
    );
    const totalRevenue = revenueTxns.reduce((s, t) => s + t.net, 0);
    const totalGross = revenueTxns.reduce((s, t) => s + t.amount, 0);
    const totalFees = revenueTxns.reduce((s, t) => s + t.fee, 0);

    // Monthly revenue by month
    const monthlyRevenue: Record<string, { gross: number; net: number; fees: number; count: number }> = {};
    for (const t of balanceTxns.data) {
      if (t.type !== 'charge') continue;
      const d = new Date(t.created * 1000);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!monthlyRevenue[key]) monthlyRevenue[key] = { gross: 0, net: 0, fees: 0, count: 0 };
      monthlyRevenue[key].gross += t.amount;
      monthlyRevenue[key].net += t.net;
      monthlyRevenue[key].fees += t.fee;
      monthlyRevenue[key].count++;
    }
    const revenueByMonth = Object.entries(monthlyRevenue)
      .map(([month, v]) => ({ month, ...v }))
      .sort((a, b) => a.month.localeCompare(b.month));

    // Subscription stats
    const activeSubs = subscriptions.data.filter((s) => s.status === 'active');
    const canceledSubs = subscriptions.data.filter((s) => s.status === 'canceled');
    const pastDueSubs = subscriptions.data.filter((s) => s.status === 'past_due');
    const mrr = activeSubs.reduce((s, sub) => {
      const item = sub.items?.data[0];
      return s + (item?.price?.unit_amount || 0);
    }, 0);

    // Recent charges
    const recentCharges = charges.data.map((c) => ({
      id: c.id,
      amount: c.amount,
      currency: c.currency,
      status: c.status,
      created: new Date(c.created * 1000).toISOString(),
      customerEmail: typeof c.customer === 'object' && c.customer && 'email' in c.customer
        ? (c.customer as any).email : null,
      customerName: typeof c.customer === 'object' && c.customer && 'name' in c.customer
        ? (c.customer as any).name : null,
      description: c.description,
      paid: c.paid,
      refunded: c.refunded,
      amountRefunded: c.amount_refunded,
      failureMessage: c.failure_message,
    }));

    // Recent invoices
    const recentInvoices = invoices.data.map((inv) => ({
      id: inv.id,
      number: inv.number,
      amount: inv.amount_due,
      amountPaid: inv.amount_paid,
      currency: inv.currency,
      status: inv.status,
      created: inv.created ? new Date(inv.created * 1000).toISOString() : null,
      dueDate: inv.due_date ? new Date(inv.due_date * 1000).toISOString() : null,
      customerEmail: typeof inv.customer === 'object' && inv.customer && 'email' in inv.customer
        ? (inv.customer as any).email : null,
      customerName: typeof inv.customer === 'object' && inv.customer && 'name' in inv.customer
        ? (inv.customer as any).name : null,
      hostedUrl: inv.hosted_invoice_url,
      pdf: inv.invoice_pdf,
      planName: typeof inv.subscription === 'object' && inv.subscription
        ? (inv.subscription as any).metadata?.planName || null : null,
    }));

    // Active subscriptions list
    const activeSubscriptions = activeSubs.map((s) => ({
      id: s.id,
      status: s.status,
      created: new Date(s.created * 1000).toISOString(),
      currentPeriodEnd: s.current_period_end
        ? new Date(s.current_period_end * 1000).toISOString() : null,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      customerEmail: typeof s.customer === 'object' && s.customer && 'email' in s.customer
        ? (s.customer as any).email : null,
      customerName: typeof s.customer === 'object' && s.customer && 'name' in s.customer
        ? (s.customer as any).name : null,
      teamName: teamOf(s.customer, s.metadata),
      planName:
        planByPrice.get(s.items?.data[0]?.price?.id ?? '') || s.metadata?.planName || s.items?.data[0]?.price?.nickname || null,
      amount: s.items?.data[0]?.price?.unit_amount || 0,
      currency: s.currency,
    }));

    return {
      configured: true,
      summary: {
        totalRevenue,
        totalGross,
        totalFees,
        mrr,
        currency: 'usd',
        activeSubscriptions: activeSubs.length,
        canceledSubscriptions: canceledSubs.length,
        pastDueSubscriptions: pastDueSubs.length,
        totalCustomers: customers.data.length,
        /** Subscriptions in the Stripe account that belong to no basefyio team (other products). */
        otherProductSubscriptions: subscriptionsAll.length - subscriptions.data.length,
      },
      revenueByMonth,
      recentCharges,
      recentInvoices,
      activeSubscriptions,
    };
  }

  /** Every team's projects with raw infrastructure cost, customer price and margin. */
  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Get('management/project-costs')
  async managementProjectCosts() {
    return this.projectCosts.getPlatformReport();
  }

  /** Re-measure database sizes and flush live counters right now. */
  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Post('management/project-costs/refresh')
  async refreshManagementProjectCosts() {
    return this.projectCosts.refreshNow();
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Get('management/cost-config')
  async getCostConfig() {
    return this.projectCosts.getConfig();
  }

  @UseGuards(JwtAuthGuard, ManagementPermissionGuard)
  @RequireManagementPermission('canManagePlans')
  @Patch('management/cost-config')
  async updateCostConfig(
    @Req() req: RequestWithTraceId,
    @Body() body: Record<string, unknown>,
  ) {
    const startedAt = Date.now();
    const audit = (success: boolean) =>
      this.observability.captureRootAction({
        traceId: req.traceId || 'unknown',
        actorUserId: (req as any).user?.sub || 'unknown',
        action: 'BILLING_COST_CONFIG_UPDATED',
        resourceType: 'system_setting',
        resourceId: 'infra_cost_config',
        severity: 'HIGH',
        success,
        latencyMs: Date.now() - startedAt,
      });
    try {
      const result = await this.projectCosts.updateConfig(body);
      await audit(true);
      return result;
    } catch (err) {
      await audit(false);
      throw err;
    }
  }

  // `passthrough`: the handler sets the status and returns the body for Nest
  // to send. Returning the Express response object, as this did before, hands
  // a cyclic structure to the global serializer, which recurses until the
  // stack overflows — after the reply had gone out, so Stripe saw a 200 and
  // the process then died and restarted on every delivery.
  @Post('webhook')
  @HttpCode(200)
  async handleWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Record<string, unknown>> {
    if (!signature) {
      res.status(400);
      return { error: 'Missing stripe-signature header' };
    }

    let event;
    try {
      const rawBody = req.rawBody;
      if (!rawBody) {
        res.status(400);
        return { error: 'Missing raw body' };
      }
      event = this.stripe.constructWebhookEvent(rawBody, signature);
    } catch (err: any) {
      this.logger.warn(`Webhook signature verification failed: ${err.message}`);
      res.status(400);
      return { error: 'Webhook signature verification failed' };
    }

    this.logger.log(`Stripe webhook received: ${event.type}`);

    // Stripe delivers at least once and retries anything that is not a 2xx,
    // so the same event can arrive twice; a plan change applied twice is a
    // support ticket. Claim the event id first, for a short time only
    // ('processing'); it is marked 'done' for days once the handler succeeded.
    // A claim left by a process that died mid-handler runs out, so Stripe's
    // retry is handled rather than acknowledged as a duplicate. A delivery
    // that meets a running claim is refused (409) and Stripe retries it later.
    // If Redis is unavailable the event is handled anyway — a missed
    // de-duplication is cheaper than a missed payment.
    const seenKey = `stripe:evt:${event.id}`;
    let fresh = true;
    let claimed = false;
    try {
      const client = this.redis.getClient();
      fresh =
        (await client.set(seenKey, WEBHOOK_CLAIM_PROCESSING, 'EX', WEBHOOK_PROCESSING_TTL_SECONDS, 'NX')) === 'OK';
      claimed = fresh;
      if (!fresh && (await client.get(seenKey)) === WEBHOOK_CLAIM_PROCESSING) {
        this.logger.warn(`Stripe webhook ${event.id} (${event.type}) is being handled elsewhere; delivery refused for a retry`);
        res.status(409);
        return { error: 'Event is being handled; retry later' };
      }
    } catch (err: any) {
      this.logger.warn(`Webhook de-duplication unavailable: ${err.message}`);
      fresh = true;
    }
    if (!fresh) {
      this.logger.log(`Stripe webhook ${event.id} (${event.type}) already handled; acknowledged again`);
      return { received: true, duplicate: true };
    }

    try {
      switch (event.type) {
        case 'checkout.session.completed':
          await this.billing.handleCheckoutCompleted(event.data.object);
          break;
        case 'customer.subscription.updated':
          await this.billing.handleSubscriptionUpdated(event.data.object);
          break;
        case 'customer.subscription.deleted':
          await this.billing.handleSubscriptionDeleted(event.data.object);
          break;
        case 'invoice.paid':
          await this.billing.handleInvoicePaid(event.data.object);
          break;
        case 'invoice.payment_failed':
          await this.billing.handleInvoicePaymentFailed(event.data.object);
          break;
        default:
          this.logger.debug(`Unhandled webhook event: ${event.type}`);
      }
    } catch (err: any) {
      this.logger.error(`Webhook handler error for ${event.type}: ${err.message}`);
      // Forget the claim and fail the delivery, so Stripe retries and the
      // retry is handled rather than acknowledged as a duplicate. Swallowing
      // the error here meant a failed plan change was never retried and never
      // visible anywhere but a log line.
      await this.redis.del(seenKey).catch(() => undefined);
      res.status(500);
      return { error: 'Webhook handler failed; the delivery will be retried' };
    }

    if (claimed) {
      try {
        await this.redis.getClient().set(seenKey, WEBHOOK_CLAIM_DONE, 'EX', WEBHOOK_SEEN_TTL_SECONDS);
      } catch (err: any) {
        // Not remembered: the claim runs out and a redelivery is handled again.
        this.logger.warn(`Webhook ${event.id} could not be marked handled: ${err.message}`);
      }
    }
    return { received: true };
  }
}
