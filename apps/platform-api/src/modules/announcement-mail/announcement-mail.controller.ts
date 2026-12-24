import { Body, Controller, Get, HttpCode, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { IsBoolean } from 'class-validator';
import { Request, Response } from 'express';
import { AnnouncementMailService } from './announcement-mail.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { authError } from '../../common/errors/auth-errors';
import { RateLimitGuard, RateLimit } from '../../common/guards/rate-limit.guard';
import { escapeHtml } from '../email/html-to-text';

export class ProductNewsPreferenceDto {
  @IsBoolean()
  productNews!: boolean;
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} | basefyio</title></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 48px 16px;">
<div style="max-width: 480px; margin: 0 auto; background: #fff; border-radius: 16px; padding: 32px; box-shadow: 0 1px 3px rgba(0,0,0,.06);">
<h1 style="font-size: 20px; margin: 0 0 12px;">${escapeHtml(title)}</h1>${body}</div></body></html>`;
}

/**
 * Product news mail: the public unsubscribe endpoints (no sign-in; the signed
 * token is the authority), the signed-in user's preference, and the owner's
 * dry run and manual trigger.
 */
@Controller()
export class AnnouncementMailController {
  constructor(private readonly announcements: AnnouncementMailService) {}

  /**
   * A confirmation page, not the opt-out itself: link scanners in mail
   * gateways open every GET in a message, and must not unsubscribe anyone.
   * The button posts to the one-click endpoint below.
   */
  @Get('mail/unsubscribe')
  @UseGuards(RateLimitGuard)
  @RateLimit(30, 60)
  confirmPage(@Query('token') token: string, @Res() res: Response) {
    const t = escapeHtml(encodeURIComponent(String(token ?? '')));
    res
      .status(200)
      .type('html')
      .send(
        page(
          'Unsubscribe from product news',
          `<p style="font-size: 15px; line-height: 1.6; color: #475569;">Stop receiving product news and feature announcement emails from basefyio. Account and security emails are not affected.</p>
<form method="post" action="?token=${t}"><button type="submit" style="background: #2563eb; color: #fff; border: 0; border-radius: 10px; padding: 12px 28px; font-size: 15px; font-weight: 600; cursor: pointer;">Unsubscribe</button></form>`,
        ),
      );
  }

  /** RFC 8058 one-click (`List-Unsubscribe=One-Click` body) and the confirmation form. */
  @Post('mail/unsubscribe')
  @HttpCode(200)
  @UseGuards(RateLimitGuard)
  @RateLimit(30, 60)
  async unsubscribe(@Query('token') token: string, @Req() req: Request, @Res() res: Response) {
    const ok = await this.announcements.unsubscribeByToken(String(token ?? ''));
    const wantsHtml = String(req.headers.accept ?? '').includes('text/html');
    if (wantsHtml) {
      res
        .status(ok ? 200 : 400)
        .type('html')
        .send(
          ok
            ? page('You are unsubscribed', '<p style="font-size: 15px; line-height: 1.6; color: #475569;">You will no longer receive product news emails from basefyio. You can turn them back on any time in your account settings.</p>')
            : page('This link is not valid', '<p style="font-size: 15px; line-height: 1.6; color: #475569;">The unsubscribe link is incomplete or was changed. You can turn product news off in your account settings instead.</p>'),
        );
      return;
    }
    res.status(ok ? 200 : 400).json(ok ? { unsubscribed: true } : { unsubscribed: false, ...authError.unsubscribeLinkInvalid() });
  }

  /** Undo from the same link (the dashboard's unsubscribe page offers it). */
  @Post('mail/resubscribe')
  @HttpCode(200)
  @UseGuards(RateLimitGuard)
  @RateLimit(30, 60)
  async resubscribe(@Query('token') token: string, @Res() res: Response) {
    const ok = await this.announcements.resubscribeByToken(String(token ?? ''));
    res.status(ok ? 200 : 400).json(ok ? { subscribed: true } : { subscribed: false, message: 'Invalid link' });
  }

  @UseGuards(JwtAuthGuard)
  @Get('auth/profile/product-news')
  getPreference(@CurrentUser() user: JwtPayload) {
    return this.announcements.getPreference(user.sub);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('auth/profile/product-news')
  setPreference(@CurrentUser() user: JwtPayload, @Body() dto: ProductNewsPreferenceDto) {
    return this.announcements.setPreference(user.sub, dto.productNews);
  }

  /** Owner only: who would get the next digest and what it looks like. Sends nothing. */
  @UseGuards(JwtAuthGuard, RootRoleGuard)
  @Post('admin/announcement-mail/dry-run')
  @HttpCode(200)
  dryRun() {
    return this.announcements.run({ dryRun: true });
  }

  /** Owner only: run now, exactly as the weekly job would (respects ENABLED and MODE). */
  @UseGuards(JwtAuthGuard, RootRoleGuard)
  @Post('admin/announcement-mail/run')
  @HttpCode(200)
  runNow() {
    return this.announcements.run();
  }
}
