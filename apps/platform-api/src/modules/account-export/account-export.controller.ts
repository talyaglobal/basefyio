import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../../common/guards/rate-limit.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { RequestWithTraceId } from '../../common/middleware/trace-id.middleware';
import { AccountExportService } from './account-export.service';
import { sendStream } from '../../common/utils/send-stream';

export class RequestAccountExportDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  password?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6,8}$/, { message: 'code must be the 6 to 8 digit code from your authenticator', context: { code: 'AUTHENTICATOR_CODE_FORMAT' } })
  code?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'emailCode must be the 6 digit code from the e-mail', context: { code: 'EMAIL_CODE_FORMAT' } })
  emailCode?: string;
}

/**
 * "Download my data" for the signed-in platform user. Dashboard session only (JwtAuthGuard
 * refuses personal API tokens). Under /api/auth so a frozen organization does not block it.
 */
@Controller('auth/me/export')
@UseGuards(JwtAuthGuard)
export class AccountExportController {
  constructor(private readonly exports: AccountExportService) {}

  /** How to re-authenticate, when the next export is allowed, and the latest export. */
  @Get()
  overview(@CurrentUser() user: JwtPayload) {
    return this.exports.overview(user.sub);
  }

  /** Starts an export after re-authentication. One per 24 hours (429 otherwise). */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(RateLimitGuard)
  @RateLimit(10, 60)
  request(@CurrentUser() user: JwtPayload, @Body() dto: RequestAccountExportDto, @Req() req: RequestWithTraceId) {
    return this.exports.request(user.sub, dto, req.traceId);
  }

  /** Accounts without a password (Google, GitHub) confirm with a code sent to their address. */
  @Post('email-code')
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(5, 60)
  emailCode(@CurrentUser() user: JwtPayload) {
    return this.exports.sendEmailCode(user.sub);
  }

  @Get(':id')
  status(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.exports.status(user.sub, id);
  }

  /** The ZIP itself, streamed to the owner of the export only. */
  @Get(':id/download')
  async download(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Req() req: RequestWithTraceId,
    @Res() res: Response,
  ) {
    const file = await this.exports.download(user.sub, id, req.traceId);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (file.stat?.size != null) res.setHeader('Content-Length', String(file.stat.size));
    sendStream(res, file.stream);
  }
}
