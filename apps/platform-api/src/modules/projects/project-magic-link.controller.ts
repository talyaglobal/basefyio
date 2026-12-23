import { Controller, Get, HttpException, HttpStatus, Query, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { authResultPage } from './auth-result-page';

/**
 * Where the link in a magic-link mail points (#564, #566).
 *
 * Unguarded on purpose, like the OAuth callback: the link used to carry the project's anon key
 * next to a six-digit code, so the key travelled in every forwarded or logged mail and the code
 * alone could be guessed. The link now carries one long random token (256 bits, one use, ten
 * minutes) and nothing else; the server finds the project from it. What authorises the request
 * is the token, which no API key would add to. Unknown tokens are counted per client IP.
 *
 * A person opens it in a browser, so the answer is a page, and it names no user.
 */
@Controller('rest/v1/auth')
export class ProjectMagicLinkController {
  constructor(private readonly sdkAuth: ProjectSdkAuthService) {}

  @Get('magic-link/confirm')
  async confirm(@Req() req: Request, @Query('token') token: string | undefined, @Res() res: Response) {
    // The token is a credential in the URL: keep it out of caches and of any Referer.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      await this.sdkAuth.confirmMagicLinkToken(token, this.clientIp(req));
      res
        .type('html')
        .send(authResultPage('Link confirmed', 'Your email address is confirmed. You can close this tab.', true));
    } catch (err: any) {
      const status = err instanceof HttpException ? err.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
      if (status === HttpStatus.TOO_MANY_REQUESTS) {
        const retry = (err.getResponse?.() as any)?.details?.retryAfterSeconds;
        if (typeof retry === 'number' && retry > 0) res.setHeader('Retry-After', String(Math.ceil(retry)));
        res.status(429).type('html').send(authResultPage('Too many attempts', 'Wait a few minutes, then open the link again.', false));
        return;
      }
      if (status >= 500) {
        res.status(status).type('html').send(authResultPage('Something went wrong', 'Request a new link in a moment.', false));
        return;
      }
      res
        .status(400)
        .type('html')
        .send(authResultPage('Link not valid', 'This link is no longer valid. Request a new one and try again.', false));
    }
  }

  /** Express's view behind the trusted proxies (`trust proxy` in main.ts), never a client-chosen hop. */
  private clientIp(req: Request): string | undefined {
    const ip = (req.ip || req.socket?.remoteAddress || '').trim();
    return ip || undefined;
  }
}
