import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { EnterpriseInquiriesService } from './enterprise-inquiries.service';

/**
 * Public Enterprise inquiry route: no session, no token. Anonymous, capped per address of
 * origin and per e-mail, checked by Turnstile when its keys are set.
 */
@Controller('enterprise')
export class EnterpriseInquiriesController {
  constructor(private readonly inquiries: EnterpriseInquiriesService) {}

  /** JSON body: the answers, `turnstileToken`, honeypot `fax`. */
  @Post('inquiries')
  @HttpCode(201)
  submit(
    // A plain object: the global ValidationPipe leaves it alone, so the service keeps the intake order.
    @Body() body: Record<string, unknown>,
    @Req() req: Request,
  ) {
    const safeBody = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    return this.inquiries.submit({ body: safeBody, ip: req.ip ?? null });
  }
}
